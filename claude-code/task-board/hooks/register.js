// task-board: Claude's plan as a live, clickable task list, for every session of a workspace.
//
// Data shape
//   Record = { sessionId, workspace, updatedAt, goal, tasks: Task[] }   one per session, in $.store under 'board:<sessionId>'
//   Task   = { title, status, phase?, note?, detail?, startedAt?, endedAt?, ops: Op[] }
//   Status = 'pending' | 'in_progress' | 'done' | 'blocked'
//   Op     = { label: string, ok: boolean, ms: number }   one tool call made while the task was in progress
//
// Each session writes only its own key, and each write replaces the whole record, so writes are idempotent
// and sessions never overwrite each other. Every session reads all records of its workspace on a timer.
// The workspace is the git repository root, or the session's directory outside a repository.
//
// Where it draws
//   Pane 'task-board'  opens at start, docked on the right at about 15% of the terminal in fullscreen.
//                      This session's board first, then the other sessions of the workspace. Every row is a button.
//   AbovePrompt        one line: the current task, its phase and activity, and the progress.

const PLUGIN = 'task-board'
const PANE = 'task-board'
const FULL_TOOL = 'mcp__' + PLUGIN + '__board'
const STATUSES = ['pending', 'in_progress', 'done', 'blocked']
const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
const PREFIX = 'board:'
const KEEP_OPS = 40
const PREVIEW_OPS = 3
const MAX_OTHERS = 10
const SHOW_DAYS = 7
const KEEP_DAYS = 30
const DAY = 24 * 60 * 60 * 1000
const REFRESH_MS = 3000
const PANE_SHARE = 0.15
const PANE_MIN_COLUMNS = 24

const ICON = { pending: '○', in_progress: '◉', done: '✔', blocked: '✖' }
const COLOR = { pending: 'inactive', in_progress: 'claude', done: 'success', blocked: 'error' }

const DESCRIPTION = [
  'Show your plan as a live task board beside the user\'s prompt. The user reads it to know what you do now, what is done, and what is left.',
  'Call it before you start any task with 2 or more steps. Call it again each time a step starts, changes phase, finishes, or gets blocked.',
  'Each call REPLACES the task list: always send every task, in order, with the same titles as before.',
  'Rules: keep exactly one task in_progress while you work. Mark a task done as soon as it is finished, not in batches.',
  'Set `phase` on the in_progress task to what you do in it now (planning, researching, coding, testing, reviewing, documenting, waiting for the user).',
  'Set `detail` to one or two sentences: what the task does and why, or what came out of it when done.',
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
          status: { type: 'string', enum: STATUSES },
          phase: { type: 'string', enum: PHASES, description: 'What you do in this task now; set it on the in_progress task' },
          detail: { type: 'string', description: 'One or two sentences: what and why, or the outcome when done' },
          note: { type: 'string', description: 'Optional short flag, such as why a task is blocked' },
        },
        required: ['title', 'status'],
      },
    },
  },
  required: ['goal', 'tasks'],
}

// Module state. session.start fills it again after every reload.
let sessionId = null
let workspace = null
let mine = null
let others = []
let othersKey = ''
let activity = null
let expanded = new Set()
let paneShown = false
let terminalColumns = null

// Parse the tool input at the boundary. Returns { goal, tasks } without ops or times, or a string that says what is wrong.
export function parseBoard(input) {
  if (!input || !Array.isArray(input.tasks)) return 'tasks must be an array'
  const tasks = []
  for (const raw of input.tasks) {
    if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return 'every task needs a title'
    if (!STATUSES.includes(raw.status)) return 'status must be one of ' + STATUSES.join(', ')
    const task = { title: raw.title.trim(), status: raw.status }
    if (PHASES.includes(raw.phase)) task.phase = raw.phase
    for (const field of ['detail', 'note']) {
      if (typeof raw[field] === 'string' && raw[field].trim()) task[field] = raw[field].trim()
    }
    tasks.push(task)
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
  return { goal, tasks }
}

// Carry ops and times from the previous tasks to the parsed ones, matched by title.
export function mergeTasks(prevTasks, parsedTasks, now) {
  const old = new Map((prevTasks ?? []).map((t) => [t.title, t]))
  return parsedTasks.map((t) => {
    const before = old.get(t.title)
    const task = { ...t, ops: before?.ops ?? [] }
    const startedAt = before?.startedAt ?? (t.status === 'in_progress' ? now : undefined)
    if (startedAt !== undefined) task.startedAt = startedAt
    if (t.status === 'done') task.endedAt = before?.status === 'done' && before.endedAt !== undefined ? before.endedAt : now
    return task
  })
}

// Normalize a path so that two sessions in the same folder name the same workspace.
export function workspaceOf(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

// The other sessions' records to show: same workspace, recent, newest first.
export function pickOthers(records, ws, selfId, now) {
  return records
    .filter((r) => r && r.workspace === ws && r.sessionId !== selfId && now - r.updatedAt < SHOW_DAYS * DAY && r.tasks?.length)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_OTHERS)
}

export function paneColumns(columns) {
  return Math.max(PANE_MIN_COLUMNS, Math.round(columns * PANE_SHARE))
}

export function summarize(tasks) {
  return tasks.filter((t) => t.status === 'done').length + '/' + tasks.length + ' done'
}

export function formatMs(ms) {
  if (!(ms >= 0)) return ''
  if (ms < 1000) return ms + 'ms'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  return m < 60 ? m + 'm ' + (s % 60) + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
}

export function formatAge(ms) {
  if (ms < 60 * 1000) return 'now'
  if (ms < 60 * 60 * 1000) return Math.floor(ms / 60000) + 'm ago'
  if (ms < DAY) return Math.floor(ms / 3600000) + 'h ago'
  return Math.floor(ms / DAY) + 'd ago'
}

function baseName(path) {
  return typeof path === 'string' ? path.split(/[\\/]/).pop() : ''
}

function clip(text, max) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

// Turn one tool call into a few words that say what Claude does.
export function describeCall(e) {
  switch (e.tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
      return 'editing ' + baseName(e.file_path)
    case 'NotebookEdit':
      return 'editing ' + baseName(e.notebook_path)
    case 'Read':
      return 'reading ' + baseName(e.file_path)
    case 'Grep':
    case 'Glob':
      return 'searching ' + clip(e.pattern, 30)
    case 'Bash':
    case 'PowerShell':
      return 'running ' + clip(e.description || e.command, 40)
    case 'Agent':
    case 'Task':
      return 'delegating: ' + clip(e.description, 40)
    case 'WebFetch':
    case 'WebSearch':
      return 'reading the web'
    case 'Skill':
      return 'loading skill ' + clip(e.skill, 30)
    case 'AskUserQuestion':
      return 'waiting for your answer'
    default:
      if (typeof e.tool === 'string' && e.tool.startsWith('mcp__')) return 'calling ' + e.tool.split('__').slice(1).join(' ')
      return 'using ' + e.tool
  }
}

function activeTask() {
  return mine?.tasks.find((t) => t.status === 'in_progress') ?? null
}

async function loadSession($) {
  sessionId = await $.session.id()
  const repo = await $.session.repo()
  workspace = workspaceOf(repo?.root ?? (await $.session.cwd()))
  mine = (await $.store.get(PREFIX + sessionId)) ?? null
  if (mine && !Array.isArray(mine.tasks)) mine = null
  activity = null
  expanded = new Set(['s:' + sessionId])
  await refreshOthers($)
  $.ui.invalidate('ui.render')
}

async function saveMine($) {
  mine = { ...mine, sessionId, workspace, updatedAt: await $.clock.now() }
  await $.store.set(PREFIX + sessionId, mine)
}

// Read every session's record of this workspace. Drop records older than KEEP_DAYS.
async function refreshOthers($) {
  const now = await $.clock.now()
  const records = []
  for (const key of await $.store.keys()) {
    if (key === 'sessions') await $.store.delete(key) // index from version 0.2
    if (!key.startsWith(PREFIX) || key === PREFIX + sessionId) continue
    const record = await $.store.get(key)
    if (!record || typeof record.updatedAt !== 'number' || now - record.updatedAt > KEEP_DAYS * DAY) {
      await $.store.delete(key)
      continue
    }
    records.push(record)
  }
  const next = pickOthers(records, workspace, sessionId, now)
  const key = JSON.stringify(next)
  if (key !== othersKey) {
    othersKey = key
    others = next
    $.ui.invalidate('ui.render')
  }
}

async function openPane($, focus) {
  paneShown = true
  const args = { id: PANE, title: 'Tasks', backgroundColor: 'transparent' }
  if (terminalColumns) args.columns = paneColumns(terminalColumns)
  await $.ui.open(focus ? { ...args, focus: true } : args)
}

function toggle($, key) {
  return () => {
    if (expanded.has(key)) expanded.delete(key)
    else expanded.add(key)
    $.ui.invalidate('ui.render')
  }
}

// The rows of one session's tasks. `live` adds the current activity and the last tool calls to the active task.
function taskRows($, ui, record, live, now) {
  const { Text, Button } = ui
  return record.tasks.flatMap((task, i) => {
    const key = 't:' + record.sessionId + ':' + i
    const active = task.status === 'in_progress'
    const open = expanded.has(key)
    const end = task.endedAt ?? (live ? now : record.updatedAt)
    const time = task.startedAt !== undefined ? formatMs(end - task.startedAt) : ''
    const out = [
      Button({
        key,
        plain: true,
        onPress: toggle($, key),
        children: [
          Text({ color: COLOR[task.status], children: [ICON[task.status]] }),
          ' ',
          Text({ bold: active, dimColor: task.status === 'pending', children: [task.title] }),
          Text({ dimColor: true, children: [time ? '  ' + time : ''] }),
        ],
      }),
    ]
    const status = [active ? task.phase : null, active && live ? activity : null, task.note].filter(Boolean)
    if (status.length) out.push(Text({ color: active ? 'warning' : 'subtle', children: ['   ' + status.join(' · ')] }))
    if (open && task.detail) out.push(Text({ children: ['   ' + task.detail] }))
    const ops = open ? task.ops : active && live ? task.ops.slice(-PREVIEW_OPS) : []
    for (const op of ops) {
      out.push(Text({ color: op.ok ? 'subtle' : 'error', children: ['   ' + (op.ok ? '·' : '✖') + ' ' + op.label + '  ' + formatMs(op.ms)] }))
    }
    if (open && task.ops.length === 0 && !task.detail) out.push(Text({ dimColor: true, children: ['   no tool calls yet'] }))
    return out
  })
}

// A session's header row: a button that folds or unfolds its tasks.
function sessionHeader($, ui, record, label, now) {
  const { Text, Button } = ui
  const key = 's:' + record.sessionId
  const open = expanded.has(key)
  const running = record.tasks.some((t) => t.status === 'in_progress')
  return Button({
    key,
    plain: true,
    onPress: toggle($, key),
    children: [
      Text({ dimColor: true, children: [open ? '▾ ' : '▸ '] }),
      Text(running ? { bold: true, color: 'claude', children: [record.goal || label] } : { bold: true, children: [record.goal || label] }),
      Text({ dimColor: true, children: ['  ' + summarize(record.tasks) + ' · ' + (label === 'this session' ? label : formatAge(now - record.updatedAt))] }),
    ],
  })
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSession($)
    await $.tool.register({ name: 'board', title: 'Task board', description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false })
    await $.command.register({ name: 'board', description: 'Open the task board pane', immediate: true })
    if (e.isInteractive) {
      // Open as soon as a render has told us the terminal's width, and read the other sessions on a timer.
      $.clock.every(REFRESH_MS, async () => {
        if (!paneShown && terminalColumns) await openPane($, false)
        await refreshOthers($)
      })
    }
    return next(e)
  })

  // /clear, /resume and /branch move to another session id, so load that session's board.
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadSession($)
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
      mine = { goal: parsed.goal, tasks: mergeTasks(mine?.tasks, parsed.tasks, await $.clock.now()) }
      await saveMine($)
      $.ui.invalidate('ui.render')
      return { result: 'Board updated: ' + summarize(mine.tasks) + '.' }
    }
    if (e.agentId) return next(e)

    const label = describeCall(e)
    const task = activeTask()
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
    if (!mine || mine.tasks.length === 0 || e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const task = activeTask()
    const line = task
      ? [Text({ color: COLOR.in_progress, children: [ICON.in_progress] }), ' ', task.title,
         Text({ color: 'warning', children: [' ' + [task.phase, activity].filter(Boolean).join(' · ')] })]
      : [Text({ color: 'claude', bold: true, children: ['Tasks'] }), ' ', mine.goal]
    return Box({
      flexDirection: 'row',
      columnGap: 1,
      width: e.props.bodyColumns,
      children: [
        Button({ key: 'open-board', plain: true, onPress: () => openPane($, true), children: line }),
        Box({ flexGrow: 1 }),
        Text({ dimColor: true, children: [summarize(mine.tasks) + ' · /board'] }),
      ],
    })
  })

  // This session's board, then the other sessions of the workspace.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    if (e.viewport?.columns) terminalColumns = e.viewport.columns
    const ui = $.ui.resolve(e)
    const { Box, Text } = ui
    const now = await $.clock.now()
    const mineRecord = mine ? { ...mine, sessionId } : null

    const sections = []
    if (mineRecord && mineRecord.tasks.length) {
      sections.push(sessionHeader($, ui, mineRecord, 'this session', now))
      if (expanded.has('s:' + sessionId)) sections.push(...taskRows($, ui, mineRecord, true, now))
    } else {
      sections.push(Text({ dimColor: true, children: ['No plan in this session yet.'] }))
    }
    if (others.length) {
      sections.push(Text({ children: [' '] }), Text({ dimColor: true, children: ['Other sessions here'] }))
      for (const record of others) {
        sections.push(sessionHeader($, ui, record, 'session', now))
        if (expanded.has('s:' + record.sessionId)) sections.push(...taskRows($, ui, record, false, now))
      }
    }
    return Box({ flexDirection: 'column', children: sections })
  })
}
