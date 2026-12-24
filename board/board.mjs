#!/usr/bin/env node
// board: a task board for coding agents, kept in one SQLite database (~/.agent-board/board.db) and shown by the herdr "Tasks" panel.
//
// Usage (the session comes from $CLAUDE_CODE_SESSION_ID, or --session <id>):
//   board goal "<text>" [--same]      a new goal opens a new group (one per request); --same renames the current one
//   board add "<title>" [--status s] [--phase p] [--detail d] [--before 12] [--group 11]   prints the step's id
//   board update 12 [--status s] [--phase p] [--detail d] [--note n] [--title t]
//   board start 12 [--phase p]      board done 12 [--detail d]
//   board block 12 --note "<what decision or thing it waits for>"      board fail 12 --note "<why it failed>"
//   board remove 12                 board list                      board pending
//   board defer [12] [--title t] [--detail "<context for a later session>"]
//   board take 13                   board resolve 13
//   board delete 13 [--any]         deletes a task for good (one made by mistake; resolve marks one done); --any: of any place
//   board discard 13 [--reason "<why>"] [--any]      a task that won't be done: it leaves the board; board stage brings it back
// Groups, steps and tasks share one sequence of numbers, so 12 names one thing. Text shows it as #12: write
// 12 in a shell, where # starts a comment.
// A pending item is a task for its whole life: backlog -> todo (taken) -> progress -> review (PR open) -> done, or discarded.
//   board tasks                     every task here with its stage
//   board task --from-session [--title t]      this session's work as a task in progress
//   board pause 13 --reason "<the reason the person gives>"      board resume 13      (only a task in progress)
//   board stage 13 <backlog|todo|progress|review|done> [--any]      board link 13 [--issue 12] [--pr 57] [--branch feat/x]
//   board place 13 <dir>            the task belongs to that folder (where its work continues), with or without a session there
//   board ops '<json list of operations>'
// An automation is a prompt an agent runs by itself, once or repeated; herdr starts it and keeps its answers:
//   board automation new --prompt "<text>" --at "09:00"|"2026-12-17 09:00" [--every once|hour|day|weekdays|week]
//        [--title t] [--cwd <dir>] [--model opus] [--notify false] [--silent true] [--browser true]      (browser: it uses Zen)
//        [--keep-open true]      (its session stays open when it is done; herdr closes it otherwise)
//   board automation list | edit 14 [same flags] | pause 14 | resume 14 | delete 14 | review <run> [--undo]
// For programs:
//   board hook                      reads a Claude Code hook event on stdin
//   board gate                      the sync hook on UserPromptSubmit: links the session to its branch's task, opens the turn
//   board view --cwd <dir> [--terminal <id>]     prints the panel's data as JSON
//   board agents --cwd <dir>...    prints the open sessions of the place and their kanban column as JSON (several --cwd: { places })
//   board session-delete <id> --cwd <dir>
//   board automations               every automation and run as JSON (herdr's Automations view)
//   board automation start 14 [--force] | tab <run> <tab> | fail <run> --note "<why>"     what starts them uses; new and edit take --json too
//   board serve [--port 47913]      answers view and agents over HTTP on 127.0.0.1, and /wait for changes
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  addStats, ancestorsUpTo, applyOps, describeCall, formatBoard, gitDelta, isUnder, locate, normPath, pendingInScope, sessionName,
  isFreshTurn, snapshotOf, stageOf, writtenFile, advanceTaken, autoTask, endByIssue, issueFromBranch, setStage, stageOfItem, OPEN_STAGES,
} from './lib/model.js'
import {
  activeStep, cacheFile, deleteBoard, deleteTask, listSessions, listTasks, loadBoard, loadSession, loadStep, loadTask, nextId,
  openStore, prune, readJson, rootDir, saveBoard, saveSession, saveStepLog, saveTask, stepCounts, writeJson, writing,
} from './lib/store.js'
import { branchInfo, diffFiles, homeOf, mergedInto, repoOf, webOf, workingCopy } from './lib/git.js'
import { deleteSession, runningSessions, sessionsHere } from './lib/sessions.js'
import { otherAgentSessions } from './lib/agent-sessions.js'
import { startsWork } from './lib/work.js'
import { mirrorTasks } from './lib/mirror.js'
import { DEFAULT_PORT, serve } from './lib/server.js'
import {
  automationsView, changeRun, deleteAutomation, editAutomation, failRun, listAutomations, newAutomation, runEvent, runOf, startRun,
} from './lib/automations.js'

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

// The kind a folder's .space/config.json gives it: workspace, devspace, code, test or docs. Null: none.
function kindIn(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, '.space', 'config.json'), 'utf8')).kind ?? null
  } catch {
    return null
  }
}

// Where a folder stands. A linked worktree stands where its repository does.
export function placeOf(dir) {
  const cwd = homeOf(dir)
  const workspaces = herdrWorkspaces()
  let devspace = null
  for (const dir of ancestorsUpTo(cwd, workspaces)) {
    const name = path.basename(dir).toLowerCase()
    if (name.endsWith('-devspace') || kindIn(dir) === 'devspace') {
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

function freshSession(sessionId, cwd) {
  return { sessionId, agent: process.env.CLAUDECODE ? 'claude-code' : process.env.AGENT_BOARD_AGENT || null, cwd, updatedAt: 0 }
}

const freshBoard = (sessionId, cwd) => ({ ...freshSession(sessionId, cwd), goal: '', groups: [], tasks: [] })

// A session's row as this process sees it: made on first sight, with its folder and herdr terminal.
function sessionHere(stored, sessionId, cwd) {
  const session = stored ?? freshSession(sessionId, cwd)
  if (!session.cwd) session.cwd = cwd
  if (process.env.HC_TERMINAL_ID) session.terminal = process.env.HC_TERMINAL_ID
  return session
}

// Change a session's own fields (activity, turn) in a write transaction. `change` returns what to
// answer; { skipWrite } leaves the session as it was.
function withSession(db, sessionId, cwd, change) {
  return writing(db, () => {
    const session = sessionHere(loadSession(db, sessionId), sessionId, cwd)
    const out = change(session)
    if (out?.skipWrite) return out
    session.updatedAt = Date.now()
    saveSession(db, session)
    return out
  })
}

// The working copy that holds `dir` and its changes now, unless `step` already has them. Git is slow,
// so this runs outside any write transaction: every session's hooks wait while one is open.
function snapshotFor(step, dir) {
  const root = dir && workingCopy(dir)
  if (!root || step.git?.snaps?.[normPath(root)]) return null
  return { key: normPath(root), path: root, snap: snapshotOf(diffFiles(root)) }
}

function addSnapshot(step, s) {
  step.git = step.git ?? { snaps: {} }
  step.git.snaps[s.key] ??= { path: s.path, snap: s.snap }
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

class Refused extends Error {}

// Apply board operations for a session, with pending items and git numbers. Returns the text to print.
// Three steps, so the write lock is held only for the database work: read what the command needs from
// transcripts, apply the operations in one transaction, then add what git says in a second one.
export function runOps(root, sessionId, cwd, ops) {
  const db = openStore(root)
  const place = placeOf(cwd)
  const seen = sessionHere(loadBoard(db, sessionId) ?? freshBoard(sessionId, cwd), sessionId, cwd)
  const origin = { sessionId, cwd: seen.cwd, home: homeOf(seen.cwd), name: selfName(root, seen) }
  let done
  try {
    done = writing(db, () => {
      const now = Date.now()
      const before = loadBoard(db, sessionId)
      const record = sessionHere(before ? { ...before } : freshBoard(sessionId, cwd), sessionId, cwd)
      const tasks = listTasks(db)
      const result = applyOps(record, ops, now, {
        pending: pendingInScope(tasks, place.scope),
        mine: tasks.filter((it) => it.session?.id === sessionId),
        origin,
        all: tasks,
        nextId: () => nextId(db),
      })
      if (result.error) throw new Refused(result.error)
      for (const it of result.items) saveTask(db, it, 'cli')
      for (const id of result.deleted) deleteTask(db, id)
      const moved = [...result.items]
      // A step started: the tasks this session took are under way.
      if (result.started.length) {
        const latest = new Map([...tasks.filter((it) => !result.deleted.includes(it.id)), ...result.items].map((it) => [it.id, it]))
        for (const it of advanceTaken([...latest.values()], sessionId, now)) {
          saveTask(db, it, 'cli')
          moved.push(it)
        }
      }
      // A task of an issue that changed column goes to its GitHub project now, not in a minute.
      const stageBefore = new Map(tasks.map((it) => [it.id, stageOfItem(it)]))
      if (moved.some((it) => it.issue && stageBefore.get(it.id) !== stageOfItem(it))) refreshSoon(root, [], { now: true })
      const board = result.board
      if (result.changed) {
        if (board.turn) board.turn = { ...board.turn, planned: true }
        board.updatedAt = now
        saveBoard(db, before, board)
      }
      return { board, result }
    })
  } catch (error) {
    if (error instanceof Refused) return { error: error.message }
    throw error
  }
  const { board, result } = done
  // What git says: a snapshot of the working copy for each step started, the changes made while each
  // finished step ran, and where the session that took a task works.
  const steps = new Map()
  for (const step of result.started) {
    const snap = snapshotFor(step, board.cwd)
    if (snap) steps.set(step.id, { snap })
  }
  for (const step of result.finished) {
    const { snap } = steps.get(step.id) ?? {}
    if (!step.git && !snap) continue
    const git = { snaps: { ...step.git?.snaps, ...(snap ? { [snap.key]: { path: snap.path, snap: snap.snap } } : {}) } }
    steps.set(step.id, { snap, stats: statsOf({ git }) })
  }
  const facts = new Map()
  for (const it of result.items) {
    const found = result.linked.includes(it.id) ? whereTaken(it) : {}
    // An issue or pull request linked by hand opens on the GitHub page of the repository the task belongs to.
    if ((it.issue || it.pr || found.issue) && (found.web ?? it.web) == null) found.web = webOf(it.session?.cwd ?? it.origin.home ?? it.origin.cwd)
    if (Object.keys(found).length) facts.set(it.id, found)
  }
  if (steps.size || facts.size) {
    writing(db, () => {
      for (const [id, { snap, stats }] of steps) {
        const step = loadStep(db, id)
        if (!step) continue
        if (snap) addSnapshot(step, snap)
        if (stats) step.git = { ...step.git, stats }
        saveStepLog(db, step)
      }
      for (const [id, found] of facts) {
        const item = loadTask(db, id)
        if (!item) continue
        if (item.issue) delete found.issue
        saveTask(db, Object.assign(item, found), 'cli')
      }
    })
  }
  return { text: [...result.lines, '', formatBoard(board)].join('\n') }
}

// ---------- Claude Code hooks ----------

export function handleHook(root, input) {
  if (!input?.session_id || input.agent_id) return // subagents do not touch the board
  const db = openStore(root)
  const sessionId = input.session_id
  const event = input.hook_event_name
  const cwd = input.cwd || process.cwd()
  if ((event === 'Stop' || event === 'SessionEnd') && runOf(db, sessionId)) writing(db, () => {
    const run = runOf(db, sessionId)
    if (run) runEvent(db, run, event, input.last_assistant_message)
  })
  if (event === 'PreToolUse') {
    const call = { tool: input.tool_name, ...(input.tool_input ?? {}) }
    const label = describeCall(call)
    const at = Date.now()
    const file = writtenFile(call)
    const active = file && activeStep(db, sessionId)
    const snap = active ? snapshotFor(active, path.dirname(path.resolve(cwd, file))) : null
    withSession(db, sessionId, cwd, (session) => {
      session.activity = { text: label, at }
      // The session's first edit or shell command: the tasks it took are under way.
      if (startsWork(input.tool_name, input.tool_input)) {
        const moved = advanceTaken(listTasks(db, sessionId), sessionId, at)
        for (const it of moved) saveTask(db, it, 'hook')
        if (moved.some((it) => it.issue)) refreshSoon(root, [], { now: true })
      }
      const step = activeStep(db, sessionId)
      if (!step) return
      step.ops = [...(step.ops ?? []), { label, at }].slice(-KEEP_OPS)
      if (snap) addSnapshot(step, snap)
      saveStepLog(db, step)
    })
  } else if (event === 'SessionStart') {
    withSession(db, sessionId, cwd, (session) => {
      session.transcript = input.transcript_path ?? session.transcript ?? null
    })
  } else if (event === 'Stop' || event === 'SessionEnd') {
    if (loadSession(db, sessionId)) withSession(db, sessionId, cwd, (session) => {
      session.activity = null
      // The turn ended: the agent's card on the anchor reads done until the next prompt.
      if (event === 'Stop' && session.turn) session.turn = { ...session.turn, ended: Date.now() }
    })
  }
}

// A session on an issue's branch works for that issue's task, whatever started it: it takes the item
// put off for the issue, or makes the task.
function taskForBranch(root, db, sessionId, cwd) {
  const held = listTasks(db, sessionId).some((it) => OPEN_STAGES.includes(stageOfItem(it)))
  const at = held ? null : branchInfo(cwd)
  const plan = at?.branch && autoTask({ sessionId, branch: at.branch, repo: at.repo, items: listTasks(db) })
  if (!plan) return
  runOps(root, sessionId, cwd, [plan.take ? { op: 'take', id: plan.take, auto: true } : { op: 'task', title: plan.create, auto: true }])
}

// A prompt that opens with the command a task of this session waits for starts that task.
function startByCommand(root, db, sessionId, cwd, prompt) {
  const command = String(prompt ?? '').trim().split(/\s+/)[0]
  const waiting = listTasks(db, sessionId).filter((it) => it.startOn === command && stageOfItem(it) === 'todo')
  if (waiting.length) runOps(root, sessionId, cwd, waiting.map((it) => ({ op: 'stage', id: it.id, stage: 'progress' })))
}

// The sync hook on UserPromptSubmit: it links the session to its branch's task, starts a task that
// waits for the prompt's command, and opens the turn. It refuses nothing.
export function handleGate(root, input) {
  if (!input?.session_id || input.agent_id) return null
  if (input.hook_event_name !== 'UserPromptSubmit') return null
  const db = openStore(root)
  const sessionId = input.session_id
  const cwd = input.cwd || process.cwd()
  // An automation's session works for its run, not for the task of the branch it happens to stand on.
  if (runOf(db, sessionId)) writing(db, () => {
    const run = runOf(db, sessionId)
    if (run) runEvent(db, run, 'UserPromptSubmit')
  })
  else taskForBranch(root, db, sessionId, cwd)
  startByCommand(root, db, sessionId, cwd, input.prompt)
  const now = Date.now()
  withSession(db, sessionId, cwd, (session) => {
    session.turn = { at: now }
  })
  return null
}

// ---------- the panel's data ----------

export function view(root, cwd, terminal) {
  const now = Date.now()
  const db = openStore(root)
  prune(db, now - KEEP_DAYS * DAY)
  const place = placeOf(cwd)
  const records = listSessions(db)
  const running = runningSessions()
  // This session: the board of the agent in the focused terminal.
  const mine = terminal
    ? records.filter((r) => r.terminal === terminal && running.has(r.sessionId)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    : null
  const current = mine ? loadBoard(db, mine.sessionId) : null
  if (current) for (const task of current.tasks) if (task.status === 'in_progress' && task.git) task.liveStats = statsOf(task)
  const sessions = sessionsHere(cwd, { selfId: current?.sessionId ?? null, records, cache: cacheFile(root, 'titles-' + normPath(cwd).replace(/[^a-z0-9]/g, '-')) })
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  const counts = stepCounts(db, 'session')
  return {
    now,
    scope: { level: place.level, name: place.name, node: place.node },
    current: current ? { ...current, name: sessions.find((s) => s.id === current.sessionId)?.name ?? current.goal } : null,
    pending: pendingInScope(listTasks(db), place.scope).filter((it) => stageOfItem(it) === 'backlog').map((it) => ({
      ...it,
      place: placeName(it),
      isOpen: running.has(it.origin.sessionId),
      terminal: running.has(it.origin.sessionId) ? byId.get(it.origin.sessionId)?.terminal ?? null : null,
    })),
    // Claude's sessions, with their boards, then the other agents' (Codex, Copilot, pi), which have none.
    sessions: [
      ...sessions.map((s) => ({ ...s, agent: 'claude', resume: ['--resume', s.id], terminal: byId.get(s.id)?.terminal ?? null, done: counts.get(s.id)?.done ?? 0, total: counts.get(s.id)?.total ?? 0 })),
      ...otherAgentSessions(cwd).map((s) => ({ ...s, terminal: null, done: 0, total: 0 })),
    ],
  }
}

// What every place's agents are read from: the sessions, the running ones, the tasks with their counts of
// steps, and the boards and session names already read. Several places share one, so asking for many
// costs little more.
function agentsWorld(root) {
  const db = openStore(root)
  return {
    db, sessions: listSessions(db), running: [...runningSessions().values()], items: listTasks(db), steps: stepCounts(db, 'task'),
    boards: new Map(), names: new Map(),
  }
}

function boardIn(world, sessionId) {
  if (!world.boards.has(sessionId)) world.boards.set(sessionId, loadBoard(world.db, sessionId))
  return world.boards.get(sessionId)
}

// How long a done task stays on the anchor's board. A discarded one is listed apart until it is pruned.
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
  const byId = new Map(world.sessions.map((r) => [r.sessionId, r]))
  const open = world.running.filter((s) => s.cwd && s.entrypoint !== 'sdk-cli' && inside(s.cwd))
  const now = Date.now()
  const live = new Set(world.running.map((s) => s.sessionId))
  const tasks = (all ? [...world.items].sort((a, b) => b.createdAt - a.createdAt) : pendingInScope(world.items, roots)).filter((it) => !(stageOfItem(it) === 'done' && now - (it.doneAt ?? 0) > SHOW_DONE))
  // The names of the open sessions, and of the closed ones an open task still waits on (its card resumes them).
  const waiting = tasks.filter((it) => it.session?.cwd && !live.has(it.session.id) && OPEN_STAGES.includes(stageOfItem(it))).map((it) => it.session.cwd)
  const names = new Map()
  for (const dir of new Set([...open.map((s) => s.cwd), ...waiting])) {
    if (!world.names.has(dir)) world.names.set(dir, sessionsHere(dir, { records: [...byId.values()], cache: cacheFile(root, 'titles-' + normPath(dir).replace(/[^a-z0-9]/g, '-')) }))
    for (const s of world.names.get(dir)) names.set(s.id, s.name)
  }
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
      discard: it.discard ?? null,
      issue: it.issue ? { ...it.issue, url: it.web ? it.web + '/issues/' + it.issue.number : null } : null,
      pr: it.pr ? { ...it.pr, url: it.pr.url ?? (it.web ? it.web + '/pull/' + it.pr.number : null) } : null,
      branch: it.branch ?? null,
      merged: stageOfItem(it) === 'done' && !it.pr && Boolean(it.base) ? it.base : null,
      session: it.session ? { id: it.session.id, cwd: it.session.cwd, name: names.get(it.session.id) ?? sessionName(null, null, byId.get(it.session.id), it.session.id), open: live.has(it.session.id), terminal: byId.get(it.session.id)?.terminal ?? null } : null,
      // The steps of every request that works for it, in any session.
      steps: world.steps.get(it.id) ?? { done: 0, total: 0 },
    })),
    agents: open.map((s) => {
      const stored = boardIn(world, s.sessionId)
      const b = stored ?? { groups: [], tasks: [] }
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
        // The id of the open task this session works on, or null: an agent with no task of its own.
        work: taskOf.get(s.sessionId) ?? null,
        updatedAt: Math.max(stored?.updatedAt ?? 0, s.updatedAt ?? 0),
      }
    }),
  }
}

// What `board agents` answers: one place, or with several an answer per place keyed by the folder as
// given, read in one go.
function agentsOf(root, cwds) {
  const world = agentsWorld(root)
  refreshSoon(root, world.items)
  if (cwds.length === 1) return agentsHere(root, cwds[0], world)
  return { now: Date.now(), places: Object.fromEntries(cwds.map((c) => [c, agentsHere(root, c, world)])) }
}

// ---------- tasks and GitHub ----------

const REFRESH_EVERY = 60 * 1000
const PR_AFTER_MERGE = 14 * 24 * 60 * 60 * 1000

// The tasks whose issue can still end them: all that haven't ended, in the backlog too.
const followsIssue = (item) => Boolean(item.issue) && !['done', 'discarded'].includes(stageOfItem(item))
const issueKey = (item) => (item.web ?? webOf(item.repo ?? item.origin.home ?? item.origin.cwd) ?? '') + '#' + item.issue.number

// How the issues of `items` stand, asked in one query: issueKey -> OPEN, COMPLETED, NOT_PLANNED or
// DUPLICATE. One GitHub gives nothing for is left out, and so is every one when gh can't answer.
function issueStates(items) {
  const asked = new Map()
  for (const item of items) {
    const key = issueKey(item)
    const repo = /github\.com\/([^/]+)\/([^/#]+)#(\d+)$/i.exec(key)
    if (repo) asked.set(key, repo.slice(1))
  }
  const keys = [...asked.keys()]
  const states = new Map()
  // GitHub takes about 100 of these at once with room to spare.
  for (let i = 0; i < keys.length; i += 100) {
    const some = keys.slice(i, i + 100)
    const query = 'query {' + some.map((key, n) => {
      const [owner, name, number] = asked.get(key)
      return ' i' + n + ': repository(owner: ' + JSON.stringify(owner) + ', name: ' + JSON.stringify(name) + ') { issue(number: ' + number + ') { state stateReason } }'
    }).join('') + ' }'
    const data = gh(['api', 'graphql', '-f', 'query=' + query])?.data
    some.forEach((key, n) => {
      const issue = data?.['i' + n]?.issue
      if (issue) states.set(key, issue.state === 'CLOSED' ? issue.stateReason ?? 'COMPLETED' : 'OPEN')
    })
  }
  return states
}

// Open tasks, and those a merge into their base put in done without a pull request: a branch merged
// into its base for testing may still get its pull request, which then decides the stage.
function watched(item, now) {
  const stage = stageOfItem(item)
  if (OPEN_STAGES.includes(stage)) return true
  return stage === 'done' && !item.pr && Boolean(item.branch) && now - (item.doneAt ?? 0) < PR_AFTER_MERGE
}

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
// A task with a pull request moves only by it: its branch merged into the base is a merge for testing.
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
  } else if (!item.pr && stageOfItem(item) !== 'done' && item.base && item.baseSha && mergedInto(item.repo, item.branch, item.base, item.baseSha)) out.stage = 'done'
  return out
}

// Bring every open task of a repository up to date with GitHub and git: asked outside the write lock,
// written in a transaction of its own that reads the task again. Then the GitHub project mirror.
export function refreshTasks(root, now = Date.now()) {
  const db = openStore(root)
  const merged = []
  const tasks = listTasks(db)
  const issues = issueStates(tasks.filter(followsIssue))
  for (const stored of tasks) {
    const asks = watched(stored, now) && stored.repo
    if (!asks && !followsIssue(stored)) continue
    const found = asks ? checkTask(stored) : {}
    const issueState = followsIssue(stored) ? issues.get(issueKey(stored)) : null
    if (issueState && issueState !== stored.issue.state) found.issueState = issueState
    if (!Object.keys(found).length) continue
    writing(db, () => {
      const item = loadTask(db, stored.id)
      if (!item || !(watched(item, now) || followsIssue(item))) return
      const end = found.stage ? null : endByIssue(item, found)
      if (found.pr && JSON.stringify(found.pr) !== JSON.stringify(item.pr)) item.pr = found.pr
      if (found.issue && !item.issue) item.issue = found.issue
      if (found.stage === 'done' && found.pr && stageOfItem(item) !== 'done' && item.base && item.session?.cwd) merged.push(item)
      if (found.issueState && item.issue) item.issue.state = found.issueState
      if (found.stage) setStage(item, found.stage, now)
      if (end) {
        setStage(item, end.stage, now)
        if (end.reason) item.discard = { reason: end.reason }
      }
      saveTask(db, item, 'refresh')
    })
  }
  afterMerge(root, merged, now)
  mirrorTasks(db, gh)
}

const MERGED_FOR = 7 * 24 * 60 * 60 * 1000
const mergedFile = (root) => cacheFile(root, 'merged')

// Run config.json's `onMerged` (a command as a JSON list) for each task whose pull request merged while
// its session worked in a linked worktree: `<command> <session folder> --task <id> --branch <b> --pr <n>`.
// A run that fails (the folder is in use, an agent still works there) is tried again at every refresh,
// for a week. herdr's worktree-close.mjs is such a command: it closes the worktree's space and removes it.
function afterMerge(root, merged, now) {
  const command = readJson(path.join(root, 'config.json'))?.onMerged
  if (!Array.isArray(command) || !command.length) return
  const was = readJson(mergedFile(root)) ?? {}
  const waiting = { ...was }
  for (const item of merged) waiting[item.id] = { cwd: item.session.cwd, branch: item.branch, pr: item.pr.number, at: now }
  for (const [id, it] of Object.entries(waiting)) {
    if (now - it.at > MERGED_FOR) {
      delete waiting[id]
      continue
    }
    try {
      execFileSync(command[0], [...command.slice(1), it.cwd, '--task', id, '--branch', String(it.branch ?? ''), '--pr', String(it.pr)], { stdio: 'ignore', timeout: 45000, windowsHide: true })
      delete waiting[id]
    } catch {
      // stays for the next refresh
    }
  }
  if (JSON.stringify(waiting) !== JSON.stringify(was)) writeJson(mergedFile(root), waiting)
}

// Start a refresh in the background when the last one is a minute old (or `now`), so `board agents`
// answers at once.
function refreshSoon(root, items, { now: right = false } = {}) {
  if (process.env.AGENT_BOARD_NO_REFRESH) return
  const stamp = cacheFile(root, 'tasks-refresh')
  const now = Date.now()
  if (!right && now - (readJson(stamp)?.at ?? 0) < REFRESH_EVERY) return
  if (!right && !items.some((it) => (watched(it, now) && it.repo) || followsIssue(it)) && !Object.keys(readJson(mergedFile(root)) ?? {}).length) return
  writeJson(stamp, { at: now })
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh-tasks'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
}

// ---------- automations ----------

function automationsOf(root) {
  const db = openStore(root)
  return automationsView(db, runningSessions(), (id) => loadSession(db, id)?.terminal)
}

// `board automation <verb>`: a line for people, JSON for start (what starts the run reads it).
function automation(root, [verb, id, extra], flags) {
  const db = openStore(root)
  const given = { ...flags, ...(typeof flags.json === 'string' ? JSON.parse(flags.json) : {}) }
  if (flags['keep-open'] !== undefined) given.keepOpen = flags['keep-open']
  const when = (a) => (a.paused ? 'paused' : a.at ? new Date(a.at).toLocaleString('sv').slice(0, 16) : 'no next time') + (a.every ? ', every ' + a.every : '')
  const line = (a) => '#' + a.id + ' ' + a.title + ' — ' + when(a)
  return writing(db, () => {
    switch (verb) {
      case 'list': return listAutomations(db).map(line).join('\n') || 'No automations.'
      case 'new': return 'created ' + line(newAutomation(db, { ...given, cwd: path.resolve(given.cwd ?? process.cwd()) }))
      case 'edit': return 'changed ' + line(editAutomation(db, id, { ...given, ...(given.cwd ? { cwd: path.resolve(given.cwd) } : {}) }))
      case 'pause': case 'resume': return verb + 'd ' + line(editAutomation(db, id, { paused: verb === 'pause' }))
      case 'delete': return 'deleted #' + deleteAutomation(db, id).id
      case 'start': return JSON.stringify(startRun(db, id, { force: Boolean(flags.force) }))
      case 'tab': return 'run #' + changeRun(db, id, { tab: extra }).id
      case 'fail': return 'run #' + failRun(db, id, typeof flags.note === 'string' ? flags.note : 'It failed.').id
      case 'review': return 'run #' + changeRun(db, id, { reviewedAt: flags.undo ? null : Date.now() }).id
      default: throw new Error('unknown verb ' + (verb ?? '') + '; run board help')
    }
  })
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
    case 'delete': return [{ op: 'delete', id: first, ...(flags.any ? { any: true } : {}) }]
    case 'discard': return [{ op: 'discard', id: first, ...(typeof flags.reason === 'string' ? { reason: flags.reason } : {}), ...(flags.any ? { any: true } : {}) }]
    case 'resolve': return [{ op: 'resolve', id: first }]
    case 'tasks': return [{ op: 'list', scope: 'tasks' }]
    case 'pause': return [{ op: 'pause', id: first, reason: typeof flags.reason === 'string' ? flags.reason : positional.slice(1).join(' ') }]
    case 'resume': return [{ op: 'resume', id: first }]
    case 'stage': return [{ op: 'stage', id: first, stage: positional[1], ...(flags.any ? { any: true } : {}) }]
    case 'link': return [{ op: 'link', id: first, ...(typeof flags.issue === 'string' ? { issue: flags.issue } : {}), ...(typeof flags.pr === 'string' ? { pr: flags.pr } : {}), ...(typeof flags.branch === 'string' ? { branch: flags.branch } : {}) }]
    case 'place': {
      const dir = path.resolve(positional[1] ?? '')
      if (!positional[1] || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail('Nothing changed. ' + (positional[1] ?? '(nothing)') + ' is not a folder.')
      return [{ op: 'place', id: first, cwd: dir, home: homeOf(dir) }]
    }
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
    // The comment at the top of this file, after its first line.
    const lines = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1)
    process.stdout.write(lines.slice(1, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.slice(3)).join('\n') + '\n')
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
    const cwds = [flags.cwd].flat().filter((c) => typeof c === 'string')
    process.stdout.write(JSON.stringify(agentsOf(root, cwds.length ? cwds : [process.cwd()])))
    return
  }
  if (command === 'automations') {
    process.stdout.write(JSON.stringify(automationsOf(root)))
    return
  }
  if (command === 'automation') {
    let text
    try {
      text = automation(root, positional, flags)
    } catch (error) {
      fail('Nothing changed. ' + error.message + '.')
    }
    process.stdout.write(text + '\n')
    return
  }
  if (command === 'serve') {
    const log = (line) => process.stdout.write(new Date().toISOString() + ' ' + line + '\n')
    const port = Number(flags.port ?? process.env.AGENT_BOARD_PORT ?? DEFAULT_PORT)
    const answer = (route, params) => route === 'view' ? view(root, params.get('cwd'), params.get('terminal')) : route === 'automations' ? automationsOf(root) : agentsOf(root, params.getAll('cwd'))
    const server = await serve(root, answer, { port, log }).catch((error) => fail('board serve: ' + error.message))
    await server.closed
    return
  }
  if (command === 'refresh-tasks') {
    refreshTasks(root)
    return
  }
  if (command === 'session-delete') {
    deleteSession(typeof flags.cwd === 'string' ? flags.cwd : process.cwd(), positional[0])
    const db = openStore(root)
    writing(db, () => deleteBoard(db, positional[0]))
    process.stdout.write('deleted ' + positional[0] + '\n')
    return
  }
  const ops = opsFor(command, positional, flags)
  if (!ops) fail('board: unknown command "' + command + '". Run board help.')
  const sessionId = typeof flags.session === 'string' ? flags.session : process.env.CLAUDE_CODE_SESSION_ID
  if (!sessionId) fail('board: no session. Run it from a Claude Code session, or pass --session <id>.')
  const stored = loadSession(openStore(root), sessionId)
  const cwd = stored?.cwd || (typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const result = runOps(root, sessionId, cwd, ops)
  if (result.error) fail('Nothing changed. ' + result.error + '.')
  process.stdout.write(result.text + '\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => fail('board: ' + error.message))
