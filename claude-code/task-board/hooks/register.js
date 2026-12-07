// task-board: a live task list in the band above the prompt.
//
// Data shape
//   Board    = { goal: string, tasks: Task[] }          set by Claude through the `board` tool
//   Task     = { title: string, status: Status, phase?: Phase, note?: string }
//   Status   = 'pending' | 'in_progress' | 'done' | 'blocked'
//   Phase    = one of PHASES
//   activity = string | null                             the main loop's current tool call
//
// Each `board` call replaces the whole board, so a repeated call converges to the same state.
// The board is saved per session id in $.store, so /resume brings it back.

const PLUGIN = 'task-board'
const TOOL = 'board'
const FULL_TOOL = 'mcp__' + PLUGIN + '__' + TOOL
const STATUSES = ['pending', 'in_progress', 'done', 'blocked']
const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
const KEEP_SESSIONS = 30

const ICON = { pending: '○', in_progress: '◉', done: '✔', blocked: '✖' }
const COLOR = { pending: 'inactive', in_progress: 'claude', done: 'success', blocked: 'error' }

const DESCRIPTION = [
  'Show your plan as a live task board above the user\'s prompt. The user reads it to know what you do now, what is done, and what is left.',
  'Call it before you start any task with 2 or more steps. Call it again each time a step starts, changes phase, finishes, or gets blocked.',
  'Each call REPLACES the whole board: always send every task, in order.',
  'Rules: keep exactly one task in_progress while you work. Mark a task done as soon as it is finished, not in batches.',
  'Set `phase` on the in_progress task to what you do in it now (planning, researching, coding, testing, reviewing, documenting, waiting for the user).',
  'Titles are short imperative phrases (under 60 characters). `goal` is the user\'s request in under 60 characters.',
  'When the user changes the request, rewrite the board. Skip the board for a single trivial step.',
].join(' ')

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    goal: { type: 'string', description: 'The user\'s request, under 60 characters' },
    tasks: {
      type: 'array',
      description: 'Every task, in order. Replaces the previous board.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short imperative phrase' },
          status: { type: 'string', enum: STATUSES },
          phase: { type: 'string', enum: PHASES, description: 'What you do in this task now; set it on the in_progress task' },
          note: { type: 'string', description: 'Optional short detail, such as why a task is blocked' },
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

// Parse the tool input at the boundary. Returns a Board, or a string that says what is wrong.
export function parseBoard(input) {
  if (!input || !Array.isArray(input.tasks)) return 'tasks must be an array'
  const tasks = []
  for (const raw of input.tasks) {
    if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return 'every task needs a title'
    if (!STATUSES.includes(raw.status)) return 'status must be one of ' + STATUSES.join(', ')
    const task = { title: raw.title.trim(), status: raw.status }
    if (PHASES.includes(raw.phase)) task.phase = raw.phase
    if (typeof raw.note === 'string' && raw.note.trim()) task.note = raw.note.trim()
    tasks.push(task)
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
  return { goal, tasks }
}

export function summarize(b) {
  const done = b.tasks.filter((t) => t.status === 'done').length
  return done + '/' + b.tasks.length + ' done'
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

// The rows to draw, in order. Done tasks fold into one row when the list is taller than `limit`.
export function layoutRows(b, limit) {
  if (b.tasks.length <= limit) return b.tasks.map((task) => ({ kind: 'task', task }))
  const done = b.tasks.filter((t) => t.status === 'done')
  const rest = b.tasks.filter((t) => t.status !== 'done')
  const rows = done.length ? [{ kind: 'folded', count: done.length }] : []
  return rows.concat(rest.map((task) => ({ kind: 'task', task })))
}

async function loadBoard($) {
  sessionId = await $.session.id()
  board = (await $.store.get('board:' + sessionId)) ?? null
  activity = null
  $.ui.invalidate('ui.render')
}

async function saveBoard($) {
  await $.store.set('board:' + sessionId, board)
  const index = ((await $.store.get('sessions')) ?? []).filter((id) => id !== sessionId)
  index.push(sessionId)
  for (const old of index.splice(0, Math.max(0, index.length - KEEP_SESSIONS))) await $.store.delete('board:' + old)
  await $.store.set('sessions', index)
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadBoard($)
    await $.tool.register({
      name: TOOL,
      title: 'Task board',
      description: DESCRIPTION,
      inputSchema: INPUT_SCHEMA,
      isDeferred: false,
    })
    return next(e)
  })

  // /clear, /resume and /branch move to another session id, so load that session's board.
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    await loadBoard($)
    return next(e)
  })

  // Only the main conversation keeps the board. Subagents do not get the tool.
  on('tool.offer', { tool: FULL_TOOL }, async ($, e) => ({ isOffered: !e.agentId }))

  on('tool.call', async ($, e, next) => {
    if (e.tool === FULL_TOOL) {
      const parsed = parseBoard(e)
      if (typeof parsed === 'string') return { result: 'Board not changed: ' + parsed + '.' }
      board = parsed
      $.ui.invalidate('ui.render')
      await saveBoard($)
      return { result: 'Board updated: ' + summarize(board) + '.' }
    }
    if (!e.agentId) {
      activity = describeCall(e)
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      activity = null
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!board || board.tasks.length === 0 || e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const working = e.props.isWorking
    const allDone = board.tasks.every((t) => t.status === 'done')

    const header = Box({
      flexDirection: 'row',
      columnGap: 1,
      children: [
        Text({ bold: true, color: 'claude', children: ['Tasks'] }),
        Text({ wrap: 'truncate-end', children: [board.goal ? '· ' + board.goal : ''] }),
        Box({ flexGrow: 1 }),
        Text({ dimColor: true, children: [summarize(board)] }),
      ],
    })

    // A finished board that Claude no longer works on shrinks to one line.
    if (allDone && !working) return header

    const limit = Math.max(3, (e.props.maxRows ?? 12) - 2)
    const rows = layoutRows(board, limit).map((row) => {
      if (row.kind === 'folded') {
        return Text({ color: 'success', dimColor: true, children: [ICON.done + ' ' + row.count + ' done'] })
      }
      const { task } = row
      const active = task.status === 'in_progress'
      const detail = [active ? task.phase : null, active && working ? activity : null, task.note].filter(Boolean).join(' · ')
      return Box({
        flexDirection: 'row',
        columnGap: 1,
        children: [
          Text({ color: COLOR[task.status], children: [ICON[task.status]] }),
          Text({
            wrap: 'truncate-end',
            bold: active,
            dimColor: task.status === 'done' || task.status === 'pending',
            children: [task.title],
          }),
          Box({ flexGrow: 1 }),
          Text({ wrap: 'truncate-end', color: active ? 'warning' : 'subtle', children: [detail] }),
        ],
      })
    })

    return Box({ flexDirection: 'column', width: e.props.bodyColumns, children: [header, ...rows] })
  })
}
