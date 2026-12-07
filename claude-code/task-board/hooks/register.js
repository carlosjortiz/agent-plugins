// task-board: a pane on the right with three boxes.
//   Current session  this session's tasks, from the `board` tool. A task expands to its detail, git changes and tool calls.
//   Pending          tasks that other, closed sessions left open, inside this session's scope (repo, devspace or workspace).
//   Sessions here    every session opened from this folder, with Resume here, Open in new tab and Delete.
//
// Data
//   Record = { sessionId, cwd, name, updatedAt, goal, tasks }   one per session, in $.store under 'board:<sessionId>'
//   Task   = { title, status, phase?, detail?, note?, startedAt?, endedAt?, ops: Op[], git?: { snaps, stats? } }
//   Each session writes only its own record and each write replaces it, so writes are idempotent.
//   Running sessions come from Claude Code's ~/.claude/sessions/<pid>.json, transcripts from ~/.claude/projects/<folder>/.
//   Workspaces come from herdr's shared "workspaces" (~/.config/herdr-app/shared.json).
import {
  addStats, ancestorsUpTo, describeCall, gitDelta, isUnder, locate, mergeTasks, normPath, parentDir,
  parseBoard, parseTitles, pendingTasks, projectDirName, sessionName, snapshotOf, summarize, writtenFile, DAY,
} from './model.js'
import { currentBox, pendingBox, sessionsBox } from './view.js'

const PANE = 'task-board'
const FULL_TOOL = 'mcp__task-board__board'
const PREFIX = 'board:'
const DISMISSED = 'dismissed:'
const KEEP_OPS = 40
const KEEP_DAYS = 30
const REFRESH_MS = 3000
const PANE_SHARE = 0.15
const PANE_MIN_COLUMNS = 24
const CHUNK = 4 * 1024 * 1024
const SCAN_BUDGET = 2 * CHUNK

const DESCRIPTION = [
  'Show your plan as a live task board beside the user\'s prompt. The user reads it to know what you do now, what is done, and what is left.',
  'Call it before you start any task with 2 or more steps. Call it again each time a step starts, changes phase, finishes, or gets blocked.',
  'Each call REPLACES the task list: always send every task, in order, with the same titles as before.',
  'Rules: keep exactly one task in_progress while you work. Mark a task done as soon as it is finished, not in batches.',
  'Set `phase` on the in_progress task to what you do in it now (planning, researching, coding, testing, reviewing, documenting, waiting for the user).',
  'Set `detail` to one or two sentences: what the task does and why, or what came out of it when done.',
  'Tasks you leave pending or in_progress at the end stay visible to later sessions as pending work, so keep them accurate.',
  'Titles are short imperative phrases (under 60 characters). `goal` is the user\'s request in under 60 characters.',
  'When the user changes the request, rewrite the board. Skip the board for a single trivial step.',
].join(' ')

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    goal: { type: 'string', description: 'The user\'s request, under 60 characters' },
    tasks: {
      type: 'array',
      description: 'Every task, in order. Replaces the previous list.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short imperative phrase; keep it the same across calls' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked'] },
          phase: { type: 'string', enum: ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting'], description: 'What you do in this task now; set it on the in_progress task' },
          detail: { type: 'string', description: 'One or two sentences: what and why, or the outcome when done' },
          note: { type: 'string', description: 'Optional short flag, such as why a task is blocked' },
        },
        required: ['title', 'status'],
      },
    },
  },
  required: ['goal', 'tasks'],
}

// ---------- module state (filled again by session.start after every reload) ----------
let self = { sessionId: null, cwd: '', place: null, claudeDir: '', home: '' }
let mine = null
let records = []
let running = new Map()
let dismissed = new Set()
let here = []
let titles = new Map()
let liveStats = new Map()
let activity = null
let expanded = new Set()
let showAllSessions = false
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
  mine = (await $.store.get(PREFIX + self.sessionId)) ?? null
  if (mine && !Array.isArray(mine.tasks)) mine = null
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
  const gone = new Set()
  for (const key of await $.store.keys()) {
    if (key === 'sessions') {
      await $.store.delete(key) // index from version 0.2
    } else if (key.startsWith(DISMISSED)) {
      gone.add(key.slice(DISMISSED.length))
    } else if (key.startsWith(PREFIX) && key !== PREFIX + self.sessionId) {
      const record = await $.store.get(key)
      if (!record || typeof record.updatedAt !== 'number' || !record.cwd || now - record.updatedAt > KEEP_DAYS * DAY) await $.store.delete(key)
      else next.push(record)
    }
  }
  records = next
  dismissed = gone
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
  here = []
  for (const entry of entries) {
    const id = entry.name.slice(0, -'.jsonl'.length)
    if (budget > 0) budget -= await scanTitles($, id, dir + '\\' + entry.name, entry.size, budget)
    here.push({ id, mtimeMs: entry.mtimeMs, running: running.get(id) ?? null, record: byId.get(id) ?? null, name: sessionName(titles.get(id)?.found, running.get(id), byId.get(id), id) })
  }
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

// After a board update: snapshot tasks that just started, freeze the numbers of tasks that just finished.
async function trackGit($, before) {
  const was = new Map((before ?? []).map((t) => [t.title, t.status]))
  for (const task of mine.tasks) {
    if (task.status === 'in_progress') await ensureSnapshot($, task, self.cwd)
    if (task.status === 'done' && was.get(task.title) !== 'done' && task.git) task.git.stats = await statsOf($, task)
  }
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

async function dismissTask($, sessionId, title) {
  await $.store.set(DISMISSED + sessionId + '|' + title, true)
  await refresh($)
}

async function workHere($, record, task) {
  const text = 'Continue this pending task from the session "' + (record.name ?? record.sessionId) + '" (' + record.cwd + '): ' + task.title + (task.detail ? '. ' + task.detail : '')
  await $.prompt.fill({ text, mode: 'replace' })
}

function scopeLabel() {
  const p = self.place
  if (!p) return ''
  const last = (path) => path.split('\\').pop()
  if (p.level === 'repo') return 'repo ' + last(p.node)
  if (p.level === 'devspace') return 'devspace ' + last(p.node) + ' and its repos'
  return p.workspace ? 'workspace ' + p.workspace : 'this folder'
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
        await refresh($)
        await refreshLiveStats($)
      })
    }
    return next(e)
  })

  // /clear, /resume and /branch move to another session id.
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadSelf($)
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
      const parsed = parseBoard(e)
      if (typeof parsed === 'string') return { result: 'Board not changed: ' + parsed + '.' }
      const before = mine?.tasks
      mine = { ...mine, goal: parsed.goal, tasks: mergeTasks(before, parsed.tasks, await $.clock.now()) }
      await trackGit($, before)
      await saveMine($)
      $.ui.invalidate('ui.render')
      return { result: 'Board updated: ' + summarize(mine.tasks) + ' done.' }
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
    const nameOf = (id) => sessionName(titles.get(id)?.found, running.get(id), records.find((r) => r.sessionId === id), id)
    const vm = {
      now: await $.clock.now(),
      sessionId: self.sessionId,
      cwd: self.cwd,
      selfName: nameOf(self.sessionId),
      mine,
      activity,
      expanded,
      liveStats,
      pending: pendingTasks(records, self.place?.scope ?? [normPath(self.cwd)], self.sessionId, new Set(running.keys()), dismissed),
      scopeLabel: scopeLabel(),
      here,
      showAllSessions,
      nameOf,
    }
    const h = {
      toggle: (key) => async () => {
        if (expanded.has(key)) expanded.delete(key)
        else expanded.add(key)
        $.ui.invalidate('ui.render')
      },
      toggleAllSessions: () => {
        showAllSessions = !showAllSessions
        $.ui.invalidate('ui.render')
      },
      workHere: (record, task) => () => workHere($, record, task),
      openSession: (id, cwd) => () => (isUnder(cwd, self.cwd) && normPath(cwd) === normPath(self.cwd) ? resumeHere($, id) : openTab($, id, cwd, nameOf(id))),
      dismiss: (id, title) => () => dismissTask($, id, title),
      resumeHere: (id) => () => resumeHere($, id),
      openTab: (id, cwd, name) => () => openTab($, id, cwd, name),
      deleteSession: (id, name) => () => deleteSession($, id, name),
    }
    return ui.Box({ flexDirection: 'column', children: [currentBox(ui, vm, h), pendingBox(ui, vm, h), sessionsBox(ui, vm, h)] })
  })
}
