// task-board: Claude's plan as a live, clickable task list.
//
// Data shape
//   Board  = { goal: string, tasks: Task[] }        Claude sets it through the `board` tool
//   Task   = { title, status, phase?, note?, detail?, startedAt?, endedAt?, ops: Op[] }
//   Status = 'pending' | 'in_progress' | 'done' | 'blocked'
//   Op     = { label: string, ok: boolean, ms: number }   one tool call made while the task was in progress
//
// Each `board` call replaces the task list. Tasks keep their ops and times across calls by title.
// The board is saved per session id in $.store, so /resume brings it back.
//
// Where it draws
//   Pane 'task-board'  the full list: a sidebar on the right in a wide fullscreen terminal, else above the prompt.
//                      Each task is a button that expands its details and tool calls.
//   AbovePrompt        one line: the current task, its phase and activity, and the progress. Press it to open the pane.

const PLUGIN = 'task-board'
const PANE = 'task-board'
const FULL_TOOL = 'mcp__' + PLUGIN + '__board'
const STATUSES = ['pending', 'in_progress', 'done', 'blocked']
const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
const KEEP_SESSIONS = 30
const KEEP_OPS = 40
const PREVIEW_OPS = 3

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

// Module state. session.start fills it from $.store again after every reload.
let sessionId = null
let board = null
let activity = null
let expanded = new Set()
let paneShown = false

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

// Carry ops and times from the previous board to the parsed one, matched by title.
export function mergeBoard(prev, parsed, now) {
  const old = new Map((prev?.tasks ?? []).map((t) => [t.title, t]))
  const tasks = parsed.tasks.map((t) => {
    const before = old.get(t.title)
    const task = { ...t, ops: before?.ops ?? [] }
    const startedAt = before?.startedAt ?? (t.status === 'in_progress' ? now : undefined)
    if (startedAt !== undefined) task.startedAt = startedAt
    if (t.status === 'done') task.endedAt = before?.status === 'done' && before.endedAt !== undefined ? before.endedAt : now
    return task
  })
  return { goal: parsed.goal, tasks }
}

export function summarize(b) {
  const done = b.tasks.filter((t) => t.status === 'done').length
  return done + '/' + b.tasks.length + ' done'
}

export function formatMs(ms) {
  if (!(ms >= 0)) return ''
  if (ms < 1000) return ms + 'ms'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  return m < 60 ? m + 'm ' + (s % 60) + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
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
  return board?.tasks.find((t) => t.status === 'in_progress') ?? null
}

async function loadBoard($) {
  sessionId = await $.session.id()
  board = (await $.store.get('board:' + sessionId)) ?? null
  activity = null
  expanded = new Set()
  $.ui.invalidate('ui.render')
}

async function saveBoard($) {
  await $.store.set('board:' + sessionId, board)
  const index = ((await $.store.get('sessions')) ?? []).filter((id) => id !== sessionId)
  index.push(sessionId)
  for (const old of index.splice(0, Math.max(0, index.length - KEEP_SESSIONS))) await $.store.delete('board:' + old)
  await $.store.set('sessions', index)
}

// Open the pane once per session by itself. A narrow terminal holds it back until the user opens it.
async function showPaneOnce($) {
  if (paneShown) return
  paneShown = true
  await $.ui.open({ id: PANE, title: 'Tasks' })
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadBoard($)
    await $.tool.register({ name: 'board', title: 'Task board', description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false })
    await $.command.register({ name: 'board', description: 'Open the task board pane', immediate: true })
    if (board && e.isInteractive) await showPaneOnce($)
    return next(e)
  })

  // /clear, /resume and /branch move to another session id, so load that session's board.
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadBoard($)
    return next(e)
  })

  on('command.run', { command: 'board' }, async ($) => {
    paneShown = true
    await $.ui.open({ id: PANE, title: 'Tasks', focus: true })
    return {}
  })

  // Only the main conversation keeps the board. Subagents do not get the tool.
  on('tool.offer', { tool: FULL_TOOL }, async ($, e) => ({ isOffered: !e.agentId }))

  on('tool.call', async ($, e, next) => {
    if (e.tool === FULL_TOOL) {
      const parsed = parseBoard(e)
      if (typeof parsed === 'string') return { result: 'Board not changed: ' + parsed + '.' }
      board = mergeBoard(board, parsed, await $.clock.now())
      $.ui.invalidate('ui.render')
      await saveBoard($)
      await showPaneOnce($)
      return { result: 'Board updated: ' + summarize(board) + '.' }
    }
    if (e.agentId) return next(e)

    const label = describeCall(e)
    const task = activeTask()
    activity = label
    $.ui.invalidate('ui.render')
    const start = await $.clock.now()
    const result = await next(e)
    if (task && board?.tasks.includes(task)) {
      task.ops = [...task.ops, { label, ok: !result?.deny && !result?.isError, ms: (await $.clock.now()) - start }].slice(-KEEP_OPS)
      $.ui.invalidate('ui.render')
      await saveBoard($)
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

  // One line above the prompt. Pressing it opens the pane.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!board || board.tasks.length === 0 || e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const task = activeTask()
    const line = task
      ? [Text({ color: COLOR.in_progress, children: [ICON.in_progress] }), ' ', task.title,
         Text({ color: 'warning', children: [' ' + [task.phase, activity].filter(Boolean).join(' · ')] })]
      : [Text({ color: 'claude', bold: true, children: ['Tasks'] }), ' ', board.goal]
    return Box({
      flexDirection: 'row',
      columnGap: 1,
      width: e.props.bodyColumns,
      children: [
        Button({ key: 'open-board', plain: true, onPress: async () => {
          paneShown = true
          await $.ui.open({ id: PANE, title: 'Tasks', focus: true })
        }, children: line }),
        Box({ flexGrow: 1 }),
        Text({ dimColor: true, children: [summarize(board) + ' · /board'] }),
      ],
    })
  })

  // The full list. Each task is a button that expands its details and tool calls.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    if (!board || board.tasks.length === 0) {
      return Text({ dimColor: true, children: ['No plan yet. Claude fills this list when it starts a task with several steps.'] })
    }
    const now = await $.clock.now()
    const toggle = (title) => () => {
      if (expanded.has(title)) expanded.delete(title)
      else expanded.add(title)
      $.ui.invalidate('ui.render')
    }

    const rows = board.tasks.flatMap((task, i) => {
      const active = task.status === 'in_progress'
      const open = expanded.has(task.title)
      const time = task.startedAt !== undefined ? formatMs((task.endedAt ?? now) - task.startedAt) : ''
      const out = [
        Button({
          key: 'task-' + i,
          plain: true,
          onPress: toggle(task.title),
          children: [
            Text({ color: COLOR[task.status], children: [ICON[task.status]] }),
            ' ',
            Text({ bold: active, dimColor: task.status === 'pending', children: [task.title] }),
            Text({ dimColor: true, children: [time ? '  ' + time : ''] }),
          ],
        }),
      ]
      // activity is null between turns, so an idle board shows only the phase.
      const status = [active ? task.phase : null, active ? activity : null, task.note].filter(Boolean)
      if (status.length) out.push(Text({ color: active ? 'warning' : 'subtle', children: ['   ' + status.join(' · ')] }))
      if (open && task.detail) out.push(Text({ children: ['   ' + task.detail] }))
      const ops = open ? task.ops : active ? task.ops.slice(-PREVIEW_OPS) : []
      for (const op of ops) {
        out.push(Text({ color: op.ok ? 'subtle' : 'error', children: ['   ' + (op.ok ? '·' : '✖') + ' ' + op.label + '  ' + formatMs(op.ms)] }))
      }
      if (open && task.ops.length === 0 && !task.detail) out.push(Text({ dimColor: true, children: ['   no tool calls yet'] }))
      return out
    })

    return Box({
      flexDirection: 'column',
      children: [
        Text({ bold: true, color: 'claude', children: [board.goal || 'Tasks'] }),
        Text({ dimColor: true, children: [summarize(board) + ' · press a task for details'] }),
        Text({ children: [' '] }),
        ...rows,
      ],
    })
  })
}
