// task-board: a pane on the right with three boxes.
//   Current session  this session's tasks, from the `board` tool. A task expands to its detail, git changes and tool calls.
//   Pending          one global list of work put off for later, shown by scope (repo, devspace or workspace).
//   Sessions here    every session opened from this folder, with Resume here, Open in new tab and Delete.
//
// Data
//   Record = { sessionId, cwd, name, updatedAt, goal, tasks }   one per session, in $.store under 'board:<sessionId>'
//   Task   = { title, status, phase?, detail?, note?, startedAt?, endedAt?, ops: Op[], git?: { snaps, stats? } }
//   Each session writes only its own record and each write replaces it, so writes are idempotent.
//   Running sessions come from Claude Code's ~/.claude/sessions/<pid>.json, transcripts from ~/.claude/projects/<folder>/.
//   Workspaces come from herdr's shared "workspaces" (~/.config/herdr-app/shared.json).
import {
  addStats, ancestorsUpTo, applyOps, describeCall, formatBoard, gitDelta, locate, normalizeBoard, normPath, parentDir,
  parseTitles, pendingInScope, projectDirName, sessionName, snapshotOf, summarize, writtenFile, DAY,
} from './model.js'
import { drawPane } from './view.js'

const PANE = 'task-board'
const FULL_TOOL = 'mcp__task-board__board'
const PREFIX = 'board:'
const PENDING = 'pending:'
const KEEP_OPS = 40
const KEEP_DAYS = 30
const REFRESH_MS = 3000
const PANE_SHARE = 0.15
const PANE_MIN_COLUMNS = 24
const CHUNK = 4 * 1024 * 1024
const SCAN_BUDGET = 2 * CHUNK

const DESCRIPTION = [
  'Your task board, shown to the user beside the prompt so they see what you do now, what is done and what is left.',
  'It works like a CLI: send one or more small operations in `ops`. The board keeps its state, so never resend tasks that did not change.',
  'Operations:',
  'add {title, status?, phase?, detail?, before?} creates a task and answers its id (T1, T2...).',
  'update {id, status?, phase?, detail?, note?, title?} changes only the fields you send.',
  'remove {id}. goal {goal} sets the one-line goal.',
  'list {scope: "mine" | "pending"}: "pending" is the list of work put off for later in this repo, devspace or workspace, with ids like P7K2.',
  'defer {id?, title?, detail?} puts work off: a task of this board (it leaves the board) or a new item. Use it when the user says to leave something for later. Put in detail the context a later session needs.',
  'take {id: P...} moves a pending item into this board. resolve {id: P...} closes it.',
  'Every call answers with the result of each operation and the board.',
  'Rules: before a task with 2 or more steps, set the goal and add the steps. Keep exactly one task in_progress while you work, with its phase (planning, researching, coding, testing, reviewing, documenting, waiting).',
  'Mark a task done as soon as it is finished. Set detail to what and why, or to the outcome when done.',
  'Titles are short imperative phrases under 60 characters. Skip the board for a single trivial step.',
].join(' ')

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    ops: {
      type: 'array',
      description: 'Operations, applied in order. One bad operation cancels the whole call.',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'update', 'remove', 'goal', 'list', 'defer', 'take', 'resolve'] },
          id: { type: 'string', description: 'Task id (T3) for update, remove and defer; pending id (P7K2) for take and resolve' },
          title: { type: 'string', description: 'Short imperative phrase' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked'] },
          phase: { type: 'string', enum: ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting'] },
          detail: { type: 'string', description: 'What and why, or the outcome when done. Empty text clears it.' },
          note: { type: 'string', description: 'Short flag, such as why a task is blocked. Empty text clears it.' },
          before: { type: 'string', description: 'add: put the new task before this id' },
          goal: { type: 'string', description: 'goal: the user\'s request, under 60 characters' },
          scope: { type: 'string', enum: ['mine', 'pending'], description: 'list: this board, or the work put off for later' },
        },
        required: ['op'],
      },
    },
  },
  required: ['ops'],
}

// ---------- module state (filled again by session.start after every reload) ----------
let self = { sessionId: null, cwd: '', place: null, claudeDir: '', home: '' }
let mine = null
let records = []
let running = new Map()
let pendingItems = []
let here = []
let titles = new Map()
let liveStats = new Map()
let activity = null
let expanded = new Set()
// Each box's first shown row, moved by the wheel over that box; where the boxes sat at the last draw.
let offsets = { current: 0, pending: 0, sessions: 0 }
let boxes = []
let lastBox = 'current'
let paneShown = false
let terminalColumns = null

// ---------- loading ----------

async function readJson($, path) {
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return null
  }
}

async function loadSelf($) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  const claudeDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? home + '\\.claude'
  const cwd = await $.session.cwd()
  const shared = await readJson($, home + '\\.config\\herdr-app\\shared.json')
  const workspaces = Array.isArray(shared?.workspaces) ? shared.workspaces : []
  let devspaceDir = null
  for (const dir of ancestorsUpTo(cwd, workspaces)) {
    const name = dir.split(/[\\/]/).pop().toLowerCase()
    if (name.endsWith('-devspace') || (await $.fs.exists(dir + '\\.claude\\devspace.config.json'))) {
      devspaceDir = dir
      break
    }
  }
  self = { sessionId: await $.session.id(), cwd, place: locate(cwd, workspaces, devspaceDir), claudeDir, home }
  const stored = (await $.store.get(PREFIX + self.sessionId)) ?? null
  mine = stored && Array.isArray(stored.tasks) ? { ...stored, ...normalizeBoard(stored) } : null
  activity = null
  liveStats = new Map()
  expanded = new Set()
  await refresh($)
}

async function saveMine($) {
  mine = { ...mine, sessionId: self.sessionId, cwd: self.cwd, name: running.get(self.sessionId)?.name ?? mine?.name ?? null, updatedAt: await $.clock.now() }
  await $.store.set(PREFIX + self.sessionId, mine)
}

// Running sessions: one JSON file per process that Claude Code writes and deletes itself.
async function loadRunning($) {
  const dir = self.claudeDir + '\\sessions'
  const next = new Map()
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    const info = await readJson($, dir + '\\' + entry.name)
    if (info?.sessionId) next.set(info.sessionId, info)
  }
  running = next
}

async function loadRecords($) {
  const now = await $.clock.now()
  const next = []
  const items = []
  for (const key of await $.store.keys()) {
    if (key === 'sessions' || key.startsWith('dismissed:')) {
      await $.store.delete(key) // keys of versions 0.2 and 0.5
    } else if (key.startsWith(PENDING)) {
      const item = await $.store.get(key)
      if (item?.id && item.origin?.cwd) items.push(item)
    } else if (key.startsWith(PREFIX) && key !== PREFIX + self.sessionId) {
      const record = await $.store.get(key)
      if (!record || typeof record.updatedAt !== 'number' || !record.cwd || now - record.updatedAt > KEEP_DAYS * DAY) await $.store.delete(key)
      else next.push(record)
    }
  }
  records = next
  pendingItems = items
}

// Read the titles a transcript gained since the last read. Spends at most `budget` bytes. Returns what it spent.
async function scanTitles($, id, path, size, budget) {
  const known = titles.get(id) ?? { scanned: 0, found: {} }
  if (known.scanned > size) known.scanned = 0
  let spent = 0
  while (known.scanned < size && spent < budget) {
    const length = Math.min(CHUNK, size - known.scanned)
    const text = await $.fs.read(path, { as: 'text', offset: known.scanned, length })
    const end = known.scanned + length >= size ? text.length : text.lastIndexOf('\n') + 1
    if (end <= 0) break
    const part = text.slice(0, end)
    known.found = parseTitles(part, known.found)
    known.scanned += new TextEncoder().encode(part).length
    spent += length
  }
  titles.set(id, known)
  return spent
}

// Every session opened from this folder, from its transcripts.
async function loadHere($) {
  const dir = self.claudeDir + '\\projects\\' + projectDirName(self.cwd)
  const entries = (await $.fs.list(dir).catch(() => [])).filter((e) => e.kind === 'file' && e.name.endsWith('.jsonl'))
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let budget = SCAN_BUDGET
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  if (mine) byId.set(self.sessionId, mine)
  const list = []
  for (const entry of entries) {
    const id = entry.name.slice(0, -'.jsonl'.length)
    if (budget > 0) budget -= await scanTitles($, id, dir + '\\' + entry.name, entry.size, budget)
    const found = titles.get(id)?.found
    // Not sessions to come back to, so the list leaves them out: a `claude -p` run, and a session nobody
    // wrote in, such as the empty one Claude Code opens before `/resume` switches to the chosen conversation.
    const isOther = id !== self.sessionId && !running.has(id)
    if (isOther && (found?.entrypoint === 'sdk-cli' || !found?.hasPrompt)) continue
    list.push({ id, startedAt: found?.startedAt ?? entry.mtimeMs, mtimeMs: entry.mtimeMs, running: running.get(id) ?? null, record: byId.get(id) ?? null, name: sessionName(found, running.get(id), byId.get(id), id) })
  }
  const rank = (s) => (s.id === self.sessionId ? 0 : 1)
  // By start date, so a session that works does not jump: this session first, then the newest.
  here = list.sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt)
}

async function refresh($) {
  await loadRunning($)
  await loadRecords($)
  await loadHere($)
  $.ui.invalidate('ui.render')
}

// ---------- git per task ----------

async function ensureSnapshot($, task, dir) {
  const copy = await $.vcs.detect({ path: dir }).catch(() => null)
  if (!copy) return
  const root = normPath(copy.root)
  task.git = task.git ?? { snaps: {} }
  if (task.git.snaps[root]) return
  const diff = await $.vcs.diff({ path: copy.root, vcs: copy.vcs, base: 'head', isStatOnly: true }).catch(() => null)
  if (diff?.files) task.git.snaps[root] = { path: copy.root, vcs: copy.vcs, snap: snapshotOf(diff.files) }
}

async function statsOf($, task) {
  let total = { modified: 0, added: 0, plus: 0, minus: 0 }
  for (const { path, vcs, snap } of Object.values(task.git?.snaps ?? {})) {
    const diff = await $.vcs.diff({ path, vcs, base: 'head', isStatOnly: true }).catch(() => null)
    if (diff?.files) total = addStats(total, gitDelta(snap, diff.files))
  }
  return total
}

// After an update: snapshot tasks that just started, freeze the numbers of tasks that just finished.
async function trackGit($, started, finished) {
  for (const task of started) await ensureSnapshot($, task, self.cwd)
  for (const task of finished) if (task.git) task.git.stats = await statsOf($, task)
}

async function refreshLiveStats($) {
  for (const [i, task] of (mine?.tasks ?? []).entries()) {
    if (task.status === 'in_progress' && expanded.has('c:' + i) && task.git) liveStats.set(task.title, await statsOf($, task))
  }
}

// ---------- actions ----------

async function openPane($, focus) {
  paneShown = true
  const args = { id: PANE, title: 'Tasks', backgroundColor: 'transparent' }
  if (terminalColumns) args.columns = Math.max(PANE_MIN_COLUMNS, Math.round(terminalColumns * PANE_SHARE))
  await $.ui.open(focus ? { ...args, focus: true } : args)
}

async function resumeHere($, id) {
  try {
    const result = await $.session.load({ id })
    if (result?.skip) $.ui.toast('Not resumed: ' + result.skip)
  } catch (error) {
    $.ui.toast('Not resumed: ' + (error?.message ?? error))
  }
}

async function openTab($, id, cwd, name) {
  const inHerdr = (await $.env.get('TERM_PROGRAM')) === 'herdr' || Boolean(await $.env.get('HC_TERMINAL_SOCKET'))
  const argv = inHerdr
    ? ['herdr-app', 'do', 'tab.new', '--name', name.slice(0, 40), '--folder', cwd, '--argv', JSON.stringify(['claude', '--resume', id])]
    : ['wt', '-w', '0', 'nt', '-d', cwd, 'pwsh', '-NoExit', '-Command', 'claude --resume ' + id]
  const run = await $.process.run(argv).catch((error) => ({ exitCode: 1, stderr: String(error?.message ?? error) }))
  if (run.exitCode !== 0) $.ui.toast('Could not open a tab: ' + (run.stderr || 'exit code ' + run.exitCode).trim().slice(0, 200))
}

async function removeTree($, path) {
  for (const entry of await $.fs.list(path).catch(() => [])) {
    const child = path + '\\' + entry.name
    if (entry.kind === 'dir') await removeTree($, child)
    else await $.fs.remove(child)
  }
  await $.fs.remove(path).catch(() => {})
}

async function deleteSession($, id, name) {
  const answer = await $.ui.ask('Delete the session "' + name + '"? Its transcript is removed and cannot be resumed.', ['Delete', 'Cancel'])
  if (answer !== 'Delete') return
  const dir = self.claudeDir + '\\projects\\' + projectDirName(self.cwd)
  await $.fs.remove(dir + '\\' + id + '.jsonl').catch(() => {})
  await removeTree($, dir + '\\' + id)
  await $.store.delete(PREFIX + id)
  titles.delete(id)
  await refresh($)
}

function nameOf(id) {
  const record = id === self.sessionId ? mine : records.find((r) => r.sessionId === id)
  return sessionName(titles.get(id)?.found, running.get(id), record, id)
}

// The pending items this session sees: those put off in its repo, devspace or workspace.
function pendingHere() {
  return pendingInScope(pendingItems, self.place?.scope ?? [normPath(self.cwd)])
}

// A new pending id, P and 4 letters or digits, that no item uses yet.
function newPendingId(now, taken) {
  let n = Math.floor(now / 7) % 1679616
  let id
  do id = 'P' + (n++ % 1679616).toString(36).padStart(4, '0')
  while (taken.has(id))
  taken.add(id)
  return id
}

// Run operations, the same way for the tool and the pane's buttons.
async function runOps($, ops) {
  const now = await $.clock.now()
  const taken = new Set(pendingItems.map((it) => it.id))
  const origin = { sessionId: self.sessionId, cwd: self.cwd, name: nameOf(self.sessionId) }
  const result = applyOps(mine ?? {}, ops, now, { pending: pendingHere(), origin, makeId: () => newPendingId(now, taken) })
  if (result.error) return result
  if (result.changed) {
    mine = { ...mine, ...result.board }
    await trackGit($, result.started, result.finished)
    await saveMine($)
  }
  // One key per item: sessions never overwrite each other's items.
  for (const item of result.pendingAdd) await $.store.set(PENDING + item.id, item)
  for (const id of result.pendingRemove) await $.store.delete(PENDING + id)
  if (result.pendingAdd.length || result.pendingRemove.length) await loadRecords($)
  $.ui.invalidate('ui.render')
  return result
}

async function resolvePending($, id) {
  await runOps($, [{ op: 'resolve', id }])
}

// Take a pending item into this board and put it in the prompt, ready to send.
async function workHere($, id) {
  const result = await runOps($, [{ op: 'take', id }])
  if (result.error) return $.ui.toast(result.error)
  const task = mine.tasks[mine.tasks.length - 1]
  await $.prompt.fill({ text: 'Work on task ' + task.id + ' of the board: ' + task.title + (task.detail ? '. ' + task.detail : ''), mode: 'replace' })
}

// The name of what Pending covers: the repo, the devspace, or the workspace.
function scopeName() {
  const p = self.place
  if (!p) return ''
  if (p.level === 'workspace' && p.workspace) return p.workspace
  return p.node.split('\\').pop()
}

// /clear, /resume and /branch move the conversation to another session id. The settings hook event for
// that (classic.SessionStart) does not reach this mod where the built-in guard cc-plugin-sec-default runs,
// so the mod checks the id itself. Returns true when it loaded another session.
async function followSession($) {
  if ((await $.session.id()) === self.sessionId) return false
  await loadSelf($)
  return true
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSelf($)
    await $.tool.register({ name: 'board', title: 'Task board', description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false })
    await $.command.register({ name: 'board', description: 'Open the task board pane', immediate: true })
    if (e.isInteractive) {
      // Open once a render has told us the terminal's width. Then keep the boxes current.
      $.clock.every(REFRESH_MS, async () => {
        if (!paneShown && terminalColumns) await openPane($, false)
        if (!(await followSession($))) await refresh($)
        await refreshLiveStats($)
      })
    }
    return next(e)
  })

  on('command.run', { command: 'board' }, async ($) => {
    await openPane($, true)
    return {}
  })

  // Only the main conversation keeps the board. Subagents do not get the tool.
  on('tool.offer', { tool: FULL_TOOL }, async ($, e) => ({ isOffered: !e.agentId }))

  on('tool.call', async ($, e, next) => {
    if (e.tool === FULL_TOOL) {
      await followSession($)
      const result = await runOps($, e.ops)
      if (result.error) return { result: 'Nothing changed. ' + result.error + '.' }
      return { result: [...result.lines, '', formatBoard(mine ?? { goal: '', tasks: [] })].join('\n') }
    }
    if (e.agentId) return next(e)

    const label = describeCall(e)
    const task = mine?.tasks.find((t) => t.status === 'in_progress') ?? null
    const file = writtenFile(e)
    if (task && file) await ensureSnapshot($, task, parentDir(file))
    activity = label
    $.ui.invalidate('ui.render')
    const start = await $.clock.now()
    const result = await next(e)
    if (task && mine?.tasks.includes(task)) {
      task.ops = [...task.ops, { label, ok: !result?.deny && !result?.isError, ms: (await $.clock.now()) - start }].slice(-KEEP_OPS)
      await saveMine($)
      $.ui.invalidate('ui.render')
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      activity = null
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  // One line above the prompt. It also reads the terminal's width for the pane.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.viewport?.columns) terminalColumns = e.viewport.columns
    if (!mine || !mine.tasks.length || e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const task = mine.tasks.find((t) => t.status === 'in_progress')
    const line = task
      ? [Text({ color: 'claude', children: ['◉'] }), ' ', task.title, Text({ color: 'warning', children: [' ' + [task.phase, activity].filter(Boolean).join(' · ')] })]
      : [Text({ color: 'claude', bold: true, children: ['Tasks'] }), ' ', mine.goal]
    return Box({
      flexDirection: 'row',
      columnGap: 1,
      width: e.props.bodyColumns,
      children: [
        Button({ key: 'open-board', plain: true, onPress: () => openPane($, true), children: line }),
        Box({ flexGrow: 1 }),
        Text({ dimColor: true, children: [summarize(mine.tasks) + ' done · /board'] }),
      ],
    })
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    if (e.viewport?.columns) terminalColumns = e.viewport.columns
    const ui = $.ui.resolve(e)
    const vm = {
      now: await $.clock.now(),
      width: e.props.bodyColumns,
      height: e.props.scroll.bodyRows,
      offsets,
      sessionId: self.sessionId,
      cwd: self.cwd,
      selfName: nameOf(self.sessionId),
      mine,
      activity,
      expanded,
      liveStats,
      pending: pendingHere(),
      scopeName: scopeName(),
      here,
    }
    const h = {
      toggle: (key) => async () => {
        if (expanded.has(key)) expanded.delete(key)
        else expanded.add(key)
        $.ui.invalidate('ui.render')
      },
      workHere: (id) => () => workHere($, id),
      openSession: (id, cwd) => () => (normPath(cwd) === normPath(self.cwd) ? resumeHere($, id) : openTab($, id, cwd, nameOf(id))),
      resolve: (id) => () => resolvePending($, id),
      resumeHere: (id) => () => resumeHere($, id),
      openTab: (id, cwd, name) => () => openTab($, id, cwd, name),
      deleteSession: (id, name) => () => deleteSession($, id, name),
    }
    const drawn = drawPane(ui, vm, h)
    boxes = drawn.boxes
    return drawn.tree
  })

  // The wheel scrolls the box under the pointer, never the whole pane. Keys scroll the box the wheel used last.
  on('ui.scroll', { requestId: PANE }, async ($, e) => {
    const row = e.pointer?.row
    const box = (row !== undefined ? boxes.find((b) => row >= b.top && row < b.top + b.height) : null) ?? boxes.find((b) => b.name === lastBox)
    if (!box) return {}
    lastBox = box.name
    const step = Math.sign(e.by) * Math.max(1, Math.abs(Math.round(e.by)))
    offsets = { ...offsets, [box.name]: Math.min(box.max, Math.max(0, box.offset + step)) }
    $.ui.invalidate('ui.render')
    return {}
  })
}
