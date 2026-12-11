#!/usr/bin/env node
// board: a task board for coding agents, kept as plain files in ~/.agent-board and shown by the herdr "Tasks" panel.
//
// Usage (the session comes from $CLAUDE_CODE_SESSION_ID, or --session <id>):
//   board goal "<text>" [--same]      a new goal opens a new group (TA, TB...); --same renames the current one
//   board add "<title>" [--status s] [--phase p] [--detail d] [--before TA2] [--group TA]   prints its id: TB1 is group TB's first task
//   board update TA2 [--status s] [--phase p] [--detail d] [--note n] [--title t]
//   board start TA2 [--phase p]      board done TA2 [--detail d]
//   board block TA2 --note "<what decision or thing it waits for>"      board fail TA2 --note "<why it failed>"
//   board remove TA2                 board list                      board pending
//   board defer [TA3] [--title t] [--detail "<context for a later session>"]
//   board take P7K2                 board resolve P7K2
// A pending item is a task for its whole life: backlog -> todo (taken) -> progress -> review (PR open) -> done.
//   board tasks                     every task here with its stage
//   board task --from-session [--title t]      this session's work as a task in progress
//   board pause P7K2 --reason "<the reason the person gives>"      board resume P7K2      (only a task in progress)
//   board stage P7K2 <backlog|todo|progress|review|done>      board link P7K2 [--issue 12] [--pr 57]
//   board ops '<json list of operations>'
// For programs:
//   board hook                      reads a Claude Code hook event on stdin
//   board gate                      the same, as a sync hook: refuses work on a request the board doesn't have
//   board view --cwd <dir> [--terminal <id>]     prints the panel's data as JSON
//   board agents --cwd <dir>...    prints the open sessions of the place and their kanban column as JSON (several --cwd: { places })
//   board session-delete <id> --cwd <dir>
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  addStats, ancestorsUpTo, applyOps, describeCall, formatBoard, gitDelta, isUnder, locate, normalizeBoard, normPath, pendingInScope, sessionName,
  isFreshTurn, snapshotOf, stageOf, writtenFile, advanceTaken, issueFromBranch, setStage, stageOfItem,
} from './lib/model.js'
import { boardFile, cacheFile, listBoards, listPending, pendingFile, readJson, removeFile, rootDir, withLock, writeJson } from './lib/store.js'
import { branchInfo, diffFiles, homeOf, mergedInto, repoOf, webOf, workingCopy } from './lib/git.js'
import { deleteSession, runningSessions, sessionsHere } from './lib/sessions.js'
import { gateStop, gateTool } from './lib/gate.js'

const KEEP_OPS = 40
const KEEP_DAYS = 30
const DAY = 24 * 60 * 60 * 1000

// ---------- arguments ----------

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const name = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) flags[name] = true
      else {
        // A flag given twice (agents --cwd a --cwd b) keeps every value.
        flags[name] = name in flags ? [flags[name], next].flat() : next
        i++
      }
    } else positional.push(a)
  }
  return { positional, flags }
}

function fail(message, code = 1) {
  process.stderr.write(message + '\n')
  process.exit(code)
}

// ---------- where a session stands ----------

function herdrWorkspaces() {
  const shared = readJson(path.join(os.homedir(), '.config', 'herdr-app', 'shared.json'))
  return Array.isArray(shared?.workspaces) ? shared.workspaces : []
}

// Where a folder stands. A linked worktree stands where its repository does.
export function placeOf(dir) {
  const cwd = homeOf(dir)
  const workspaces = herdrWorkspaces()
  let devspace = null
  for (const dir of ancestorsUpTo(cwd, workspaces)) {
    const name = path.basename(dir).toLowerCase()
    if (name.endsWith('-devspace') || fs.existsSync(path.join(dir, '.claude', 'devspace.config.json'))) {
      devspace = dir
      break
    }
  }
  const place = locate(cwd, workspaces, devspace, repoOf(cwd))
  const name = place.level === 'workspace' && place.workspace ? place.workspace : place.node.split('\\').pop()
  return { ...place, name }
}

// The place a pending item belongs to: { node, name }, for the panel's groups.
function placeName(item) {
  const p = placeOf(item.origin.home ?? item.origin.cwd)
  return { node: p.node, name: p.name }
}

// The stored pending items that belong inside `scope`.
function pendingAt(root, scope) {
  return pendingInScope(listPending(root).filter((it) => it?.id && it.origin?.cwd), scope)
}

function newPendingId(now, taken) {
  let n = Math.floor(now / 7) % 1679616
  let id
  do id = 'P' + (n++ % 1679616).toString(36).padStart(4, '0')
  while (taken.has(id))
  taken.add(id)
  return id
}

// Write a task item under its own lock, so a refresh from GitHub and a command never interleave.
function writeItem(root, item) {
  const file = pendingFile(root, item.id)
  withLock(file, () => writeJson(file, item))
}

// Where the session that takes a task works: its repository, branch and starting commit, its base when
// in a linked worktree, and the issue its branch names (issue-start's feat/123-name) unless one is linked.
function whereTaken(item) {
  const at = branchInfo(item.session.cwd)
  if (!at) return {}
  const out = { repo: at.repo, branch: at.branch, base: at.base, baseSha: at.head, web: webOf(at.repo) }
  const issue = issueFromBranch(at.branch)
  if (issue && !item.issue) out.issue = { number: issue }
  return out
}

// ---------- the board of one session ----------

function freshRecord(sessionId, cwd) {
  return { sessionId, agent: process.env.CLAUDECODE ? 'claude-code' : process.env.AGENT_BOARD_AGENT || null, terminal: null, cwd, updatedAt: 0, goal: '', tasks: [], activity: null }
}

// Read, change and write a session's board under its lock. `change` returns what to print.
function withBoard(root, sessionId, cwd, change) {
  const file = boardFile(root, sessionId)
  return withLock(file, () => {
    const stored = readJson(file)
    const record = stored ? { ...stored, ...normalizeBoard(stored) } : freshRecord(sessionId, cwd)
    delete record.nextId // one counter per group now (normalizeBoard)
    if (!record.cwd) record.cwd = cwd
    if (process.env.HC_TERMINAL_ID) record.terminal = process.env.HC_TERMINAL_ID
    const out = change(record)
    if (out?.skipWrite) return out
    record.updatedAt = Date.now()
    writeJson(file, record)
    return out
  })
}

function snapshotTask(task, dir) {
  const root = dir && workingCopy(dir)
  if (!root) return
  const key = normPath(root)
  task.git = task.git ?? { snaps: {} }
  if (task.git.snaps[key]) return
  task.git.snaps[key] = { path: root, snap: snapshotOf(diffFiles(root)) }
}

function statsOf(task) {
  let total = { modified: 0, added: 0, plus: 0, minus: 0 }
  for (const { path: root, snap } of Object.values(task.git?.snaps ?? {})) {
    if (fs.existsSync(root)) total = addStats(total, gitDelta(snap, diffFiles(root)))
  }
  return total
}

function selfName(root, record) {
  const here = sessionsHere(record.cwd, { selfId: record.sessionId, records: [record], cache: cacheFile(root, 'titles-' + normPath(record.cwd).replace(/[^a-z0-9]/g, '-')) })
  return here.find((s) => s.id === record.sessionId)?.name ?? sessionName({}, null, record, record.sessionId)
}

// Apply board operations for a session, with pending items and git numbers. Returns the text to print.
export function runOps(root, sessionId, cwd, ops) {
  const place = placeOf(cwd)
  return withBoard(root, sessionId, cwd, (record) => {
    const now = Date.now()
    const pending = pendingAt(root, place.scope)
    const taken = new Set(listPending(root).map((it) => it.id))
    const origin = { sessionId, cwd: record.cwd, home: homeOf(record.cwd), name: selfName(root, record) }
    const result = applyOps(record, ops, now, { pending, origin, makeId: () => newPendingId(now, taken) })
    if (result.error) return { error: result.error, skipWrite: true }
    Object.assign(record, result.board)
    if (result.changed && record.turn) record.turn.planned = true
    for (const task of result.started) snapshotTask(task, record.cwd)
    for (const task of result.finished) if (task.git) task.git.stats = statsOf(task)
    const items = new Map(result.items.map((it) => [it.id, it]))
    for (const id of result.linked) Object.assign(items.get(id), whereTaken(items.get(id)))
    // An issue or pull request linked by hand opens on the GitHub page of the repository the task belongs to.
    for (const it of items.values()) if ((it.issue || it.pr) && it.web === undefined) it.web = webOf(it.session?.cwd ?? it.origin.home ?? it.origin.cwd)
    // A step started: the tasks this session took are under way.
    if (result.started.length) {
      const all = [...pending.filter((it) => !items.has(it.id)), ...items.values()]
      for (const it of advanceTaken(all, sessionId, now)) items.set(it.id, it)
    }
    for (const item of items.values()) writeItem(root, item)
    return { text: [...result.lines, '', formatBoard(record)].join('\n'), skipWrite: !result.changed }
  })
}

// ---------- Claude Code hooks ----------

export function handleHook(root, input) {
  if (!input?.session_id || input.agent_id) return // subagents do not touch the board
  const event = input.hook_event_name
  const cwd = input.cwd || process.cwd()
  if (event === 'PreToolUse') {
    const call = { tool: input.tool_name, ...(input.tool_input ?? {}) }
    withBoard(root, input.session_id, cwd, (record) => {
      const label = describeCall(call)
      record.activity = { text: label, at: Date.now() }
      const task = record.tasks.find((t) => t.status === 'in_progress')
      if (task) {
        task.ops = [...(task.ops ?? []), { label, at: Date.now() }].slice(-KEEP_OPS)
        const file = writtenFile(call)
        if (file) snapshotTask(task, path.dirname(path.resolve(cwd, file)))
      }
    })
  } else if (event === 'SessionStart') {
    withBoard(root, input.session_id, cwd, (record) => {
      record.cwd = record.cwd || cwd
      record.transcript = input.transcript_path ?? record.transcript ?? null
    })
  } else if (event === 'Stop' || event === 'SessionEnd') {
    if (fs.existsSync(boardFile(root, input.session_id))) withBoard(root, input.session_id, cwd, (record) => { record.activity = null })
  }
}

// The sync hooks (UserPromptSubmit, PreToolUse, Stop) that keep the board in step with the work.
// Returns the hook's JSON answer, or null to let the call through.
export function handleGate(root, input) {
  if (!input?.session_id || input.agent_id) return null
  const event = input.hook_event_name
  const cwd = input.cwd || process.cwd()
  const file = boardFile(root, input.session_id)
  if (event === 'UserPromptSubmit') {
    const now = Date.now()
    withBoard(root, input.session_id, cwd, (record) => { record.turn = { at: now, calls: 0, planned: false } })
    // The session got a request: the tasks it took are under way.
    for (const it of advanceTaken(listPending(root).filter((x) => x?.id), input.session_id, now)) writeItem(root, it)
    return null
  }
  if (event === 'PreToolUse' && fs.existsSync(file)) {
    return withBoard(root, input.session_id, cwd, (record) => {
      const { turn, deny } = gateTool(record.turn, input.tool_name, input.tool_input)
      if (turn === record.turn) return { skipWrite: true }
      record.turn = turn
      return deny ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: deny } } : null
    })
  }
  if (event === 'Stop' && fs.existsSync(file)) {
    const reason = gateStop(readJson(file), input.stop_hook_active)
    if (reason) return { decision: 'block', reason }
    withBoard(root, input.session_id, cwd, (record) => {
      if (!record.turn) return { skipWrite: true }
      record.turn = { ...record.turn, ended: Date.now() }
    })
  }
  return null
}

// ---------- the panel's data ----------

export function view(root, cwd, terminal) {
  const now = Date.now()
  const place = placeOf(cwd)
  const records = listBoards(root)
  for (const r of records) if (now - (r.updatedAt ?? 0) > KEEP_DAYS * DAY) removeFile(boardFile(root, r.sessionId))
  for (const it of listPending(root)) if (it?.doneAt && now - it.doneAt > KEEP_DAYS * DAY) removeFile(pendingFile(root, it.id))
  const running = runningSessions()
  // This session: the board of the agent in the focused terminal.
  const mine = terminal
    ? records.filter((r) => r.terminal === terminal && running.has(r.sessionId)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    : null
  let current = null
  if (mine) {
    current = { ...mine, ...normalizeBoard(mine) }
    for (const task of current.tasks) if (task.status === 'in_progress' && task.git) task.liveStats = statsOf(task)
  }
  const sessions = sessionsHere(cwd, { selfId: current?.sessionId ?? null, records, cache: cacheFile(root, 'titles-' + normPath(cwd).replace(/[^a-z0-9]/g, '-')) })
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  return {
    now,
    scope: { level: place.level, name: place.name, node: place.node },
    current: current ? { ...current, name: sessions.find((s) => s.id === current.sessionId)?.name ?? current.goal } : null,
    pending: pendingAt(root, place.scope).filter((it) => stageOfItem(it) === 'backlog').map((it) => ({
      ...it,
      place: placeName(it),
      isOpen: running.has(it.origin.sessionId),
      terminal: running.has(it.origin.sessionId) ? records.find((r) => r.sessionId === it.origin.sessionId)?.terminal ?? null : null,
    })),
    sessions: sessions.map((s) => {
      const r = byId.get(s.id)
      return { ...s, terminal: r?.terminal ?? null, done: r ? r.tasks.filter((t) => t.status === 'done').length : 0, total: r ? r.tasks.length : 0 }
    }),
  }
}

// What every place's agents are read from: the boards, the running sessions, and the session names
// of each folder already read. Several places share one, so asking for many costs little more.
function agentsWorld(root) {
  return { boards: listBoards(root), running: [...runningSessions().values()], items: listPending(root).filter((it) => it?.id && it.origin?.cwd), names: new Map() }
}

// How long a done task stays on the anchor's board.
const SHOW_DONE = 7 * DAY

// The open Claude sessions inside the place of `cwd` (a linked worktree counts where its repository is),
// each with its board's current group and kanban column, for the anchor tab's board.
// `cwd` "*" is every place at once, for the global board.
export function agentsHere(root, cwd, world = agentsWorld(root)) {
  const all = cwd === '*'
  const place = all ? { level: 'all', name: 'All', node: '*', scope: [] } : placeOf(cwd)
  // The anchor sees its own folder and what lies inside it, never its siblings; a workspace root keeps
  // all the workspace's roots.
  const node = all || place.level === 'workspace' ? place.node : normPath(homeOf(cwd))
  const roots = all || place.level === 'workspace' ? place.scope : [node]
  const inside = (dir) => all || roots.some((r) => isUnder(homeOf(dir), r))
  const byId = new Map(world.boards.map((r) => [r.sessionId, r]))
  const open = world.running.filter((s) => s.cwd && s.entrypoint !== 'sdk-cli' && inside(s.cwd))
  const names = new Map()
  for (const dir of new Set(open.map((s) => s.cwd))) {
    if (!world.names.has(dir)) world.names.set(dir, sessionsHere(dir, { records: [...byId.values()], cache: cacheFile(root, 'titles-' + normPath(dir).replace(/[^a-z0-9]/g, '-')) }))
    for (const s of world.names.get(dir)) names.set(s.id, s.name)
  }
  const now = Date.now()
  const live = new Set(world.running.map((s) => s.sessionId))
  const tasks = (all ? [...world.items].sort((a, b) => b.createdAt - a.createdAt) : pendingInScope(world.items, roots)).filter((it) => !(stageOfItem(it) === 'done' && now - (it.doneAt ?? 0) > SHOW_DONE))
  // The open task each session works on: the one it moved last.
  const taskOf = new Map()
  for (const it of [...tasks].sort((a, b) => (a.stageAt ?? 0) - (b.stageAt ?? 0))) if (it.session && OPEN_STAGES.includes(stageOfItem(it))) taskOf.set(it.session.id, it.id)
  return {
    now,
    scope: { level: place.level, name: node === place.node ? place.name : node.split('\\').pop(), node, roots },
    // Every task of the place, each with the session working on it while that session is open.
    tasks: tasks.map((it) => ({
      id: it.id,
      title: it.title,
      detail: it.detail ?? null,
      // Where it was put off: the session's name and folder, and when.
      from: { name: it.origin.name ?? null, cwd: it.origin.cwd, at: it.createdAt ?? null },
      // The folder it belongs to: where its session works while it is open, else where it was put off.
      cwd: (OPEN_STAGES.includes(stageOfItem(it)) && it.session?.cwd) || it.origin.home || it.origin.cwd,
      stage: stageOfItem(it),
      stageAt: it.stageAt ?? it.createdAt,
      doneAt: it.doneAt ?? null,
      pause: it.pause ?? null,
      issue: it.issue ? { ...it.issue, url: it.web ? it.web + '/issues/' + it.issue.number : null } : null,
      pr: it.pr ? { ...it.pr, url: it.pr.url ?? (it.web ? it.web + '/pull/' + it.pr.number : null) } : null,
      branch: it.branch ?? null,
      merged: stageOfItem(it) === 'done' && !it.pr && Boolean(it.base) ? it.base : null,
      session: it.session ? { id: it.session.id, cwd: it.session.cwd, open: live.has(it.session.id), terminal: byId.get(it.session.id)?.terminal ?? null } : null,
    })),
    agents: open.map((s) => {
      const stored = byId.get(s.sessionId)
      const b = normalizeBoard(stored)
      // A request with no plan yet is not the last group's work: show what the agent does instead.
      const fresh = isFreshTurn(stored?.turn)
      const group = fresh ? null : b.groups[b.groups.length - 1] ?? null
      const tasks = fresh ? [] : b.tasks.filter((t) => t.group === group?.id)
      const active = tasks.find((t) => t.status === 'in_progress') ?? tasks.find((t) => t.status === 'blocked') ?? null
      return {
        sessionId: s.sessionId,
        terminal: stored?.terminal ?? null,
        cwd: s.cwd,
        name: names.get(s.sessionId) ?? sessionName(null, s, stored, s.sessionId),
        goal: group?.goal ?? '',
        stage: stageOf(b, stored?.turn),
        activity: stored?.activity?.text ?? null,
        done: tasks.filter((t) => t.status === 'done').length,
        total: tasks.length,
        blocked: tasks.filter((t) => t.status === 'blocked').length,
        task: active ? { id: active.id, title: active.title, status: active.status, phase: active.phase ?? null } : null,
        // The open task (P7K2) this session works on, or null: an agent with no task of its own.
        work: taskOf.get(s.sessionId) ?? null,
        updatedAt: Math.max(stored?.updatedAt ?? 0, s.updatedAt ?? 0),
      }
    }),
  }
}

// ---------- tasks and GitHub ----------

const REFRESH_EVERY = 60 * 1000
const OPEN_STAGES = ['todo', 'progress', 'review']

// gh, or the command AGENT_BOARD_GH names as a JSON list (tests use a fake). null when it can't run.
function gh(args, cwd) {
  const cmd = process.env.AGENT_BOARD_GH ? JSON.parse(process.env.AGENT_BOARD_GH) : ['gh']
  try {
    return JSON.parse(execFileSync(cmd[0], [...cmd.slice(1), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, windowsHide: true }))
  } catch {
    return null
  }
}

// What GitHub and git say of an open task now: its pull request (found by its branch, else the one
// linked by hand), the issue that request closes, and the stage they put it in. {} when nothing new.
export function checkTask(item) {
  const out = {}
  const fields = 'number,state,url,closingIssuesReferences'
  let pr = item.branch && item.branch !== item.base ? gh(['pr', 'list', '--head', item.branch, '--state', 'all', '--limit', '1', '--json', fields], item.repo)?.[0] : null
  if (!pr && item.pr?.number) pr = gh(['pr', 'view', String(item.pr.number), '--json', fields], item.repo)
  if (pr?.number) {
    out.pr = { number: pr.number, url: pr.url, state: pr.state }
    const closes = pr.closingIssuesReferences?.[0]?.number
    if (closes && !item.issue) out.issue = { number: closes }
    if (pr.state === 'MERGED') out.stage = 'done'
    else if (pr.state === 'OPEN' && stageOfItem(item) !== 'review') out.stage = 'review'
  } else if (item.base && item.baseSha && mergedInto(item.repo, item.branch, item.base, item.baseSha)) out.stage = 'done'
  return out
}

// Bring every open task of a repository up to date with GitHub and git, each under its lock.
export function refreshTasks(root, now = Date.now()) {
  for (const stored of listPending(root)) {
    if (!stored?.id || !OPEN_STAGES.includes(stageOfItem(stored)) || !stored.repo) continue
    const found = checkTask(stored)
    if (!Object.keys(found).length) continue
    const file = pendingFile(root, stored.id)
    withLock(file, () => {
      const item = readJson(file)
      if (!item || !OPEN_STAGES.includes(stageOfItem(item))) return
      if (found.pr && JSON.stringify(found.pr) !== JSON.stringify(item.pr)) item.pr = found.pr
      if (found.issue && !item.issue) item.issue = found.issue
      if (found.stage) setStage(item, found.stage, now)
      writeJson(file, item)
    })
  }
}

// Start a refresh in the background when the last one is a minute old, so `board agents` answers at once.
function refreshSoon(root) {
  if (process.env.AGENT_BOARD_NO_REFRESH) return
  const stamp = cacheFile(root, 'tasks-refresh')
  const now = Date.now()
  if (now - (readJson(stamp)?.at ?? 0) < REFRESH_EVERY) return
  if (!listPending(root).some((it) => OPEN_STAGES.includes(stageOfItem(it)) && it.repo)) return
  writeJson(stamp, { at: now })
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh-tasks'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
}

// ---------- commands ----------

const SHORTCUTS = {
  start: (id, f) => ({ op: 'update', id, status: 'in_progress', ...(f.phase ? { phase: f.phase } : {}) }),
  done: (id, f) => ({ op: 'update', id, status: 'done', ...(f.detail ? { detail: f.detail } : {}) }),
  block: (id, f) => ({ op: 'update', id, status: 'blocked', ...(f.note ? { note: f.note } : {}) }),
  fail: (id, f) => ({ op: 'update', id, status: 'failed', ...(f.note ? { note: f.note } : {}), ...(f.detail ? { detail: f.detail } : {}) }),
}
const FIELDS = ['status', 'phase', 'detail', 'note', 'title', 'before', 'group']
const pick = (flags) => Object.fromEntries(FIELDS.filter((k) => typeof flags[k] === 'string').map((k) => [k, flags[k]]))

function opsFor(command, positional, flags) {
  const [first] = positional
  switch (command) {
    case 'goal': return [{ op: 'goal', goal: positional.join(' '), ...(flags.same ? { same: true } : {}) }]
    case 'add': return [{ op: 'add', ...pick(flags), title: first }]
    case 'update': return [{ op: 'update', id: first, ...pick(flags) }]
    case 'start': case 'done': case 'block': case 'fail': return [SHORTCUTS[command](first, flags)]
    case 'remove': return [{ op: 'remove', id: first }]
    case 'list': return [{ op: 'list', scope: 'mine' }]
    case 'pending': return [{ op: 'list', scope: 'pending' }]
    case 'defer': return [{ op: 'defer', ...(first ? { id: first } : {}), ...pick(flags) }]
    case 'take': return [{ op: 'take', id: first }]
    case 'resolve': return [{ op: 'resolve', id: first }]
    case 'tasks': return [{ op: 'list', scope: 'tasks' }]
    case 'pause': return [{ op: 'pause', id: first, reason: typeof flags.reason === 'string' ? flags.reason : positional.slice(1).join(' ') }]
    case 'resume': return [{ op: 'resume', id: first }]
    case 'stage': return [{ op: 'stage', id: first, stage: positional[1] }]
    case 'link': return [{ op: 'link', id: first, ...(typeof flags.issue === 'string' ? { issue: flags.issue } : {}), ...(typeof flags.pr === 'string' ? { pr: flags.pr } : {}) }]
    case 'task': return flags['from-session'] ? [{ op: 'task', ...(typeof flags.title === 'string' ? { title: flags.title } : {}) }] : null
    case 'ops': return JSON.parse(first ?? '[]')
    default: return null
  }
}

async function readStdin() {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  return text
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  const { positional, flags } = parseArgs(rest)
  const root = rootDir()
  if (!command || command === 'help' || flags.help) {
    process.stdout.write(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(1, 26).map((l) => l.slice(3)).join('\n') + '\n')
    return
  }
  if (command === 'hook') {
    try {
      handleHook(root, JSON.parse(await readStdin()))
    } catch (error) {
      process.stderr.write('board hook: ' + error.message + '\n') // never block Claude
    }
    return
  }
  if (command === 'gate') {
    try {
      const answer = handleGate(root, JSON.parse(await readStdin()))
      if (answer && !answer.skipWrite) process.stdout.write(JSON.stringify(answer))
    } catch (error) {
      process.stderr.write('board gate: ' + error.message + '\n') // a broken gate lets everything through
    }
    return
  }
  if (command === 'view') {
    const cwd = typeof flags.cwd === 'string' ? flags.cwd : process.cwd()
    process.stdout.write(JSON.stringify(view(root, cwd, typeof flags.terminal === 'string' ? flags.terminal : null)))
    return
  }
  if (command === 'agents') {
    // Several --cwd: one answer per place, keyed by the folder as given, read in one run.
    refreshSoon(root)
    const cwds = [flags.cwd].flat().filter((c) => typeof c === 'string')
    if (cwds.length > 1) {
      const world = agentsWorld(root)
      process.stdout.write(JSON.stringify({ now: Date.now(), places: Object.fromEntries(cwds.map((c) => [c, agentsHere(root, c, world)])) }))
    } else process.stdout.write(JSON.stringify(agentsHere(root, cwds[0] ?? process.cwd())))
    return
  }
  if (command === 'refresh-tasks') {
    refreshTasks(root)
    return
  }
  if (command === 'session-delete') {
    deleteSession(typeof flags.cwd === 'string' ? flags.cwd : process.cwd(), positional[0])
    removeFile(boardFile(root, positional[0]))
    process.stdout.write('deleted ' + positional[0] + '\n')
    return
  }
  const ops = opsFor(command, positional, flags)
  if (!ops) fail('board: unknown command "' + command + '". Run board help.')
  const sessionId = typeof flags.session === 'string' ? flags.session : process.env.CLAUDE_CODE_SESSION_ID
  if (!sessionId) fail('board: no session. Run it from a Claude Code session, or pass --session <id>.')
  const stored = readJson(boardFile(root, sessionId))
  const cwd = stored?.cwd || (typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const result = runOps(root, sessionId, cwd, ops)
  if (result.error) fail('Nothing changed. ' + result.error + '.')
  process.stdout.write(result.text + '\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => fail('board: ' + error.message))
