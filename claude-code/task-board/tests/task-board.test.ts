import { expect, mock, test } from 'claude-code/testing'

const TOOL = 'mcp__task-board__board'
const DAY = 24 * 60 * 60 * 1000

const BAND = {
  plugin: 'task-board',
  component: 'AbovePrompt',
  surface: 'terminal',
  viewport: { columns: 200, rows: 50, isFullscreen: true },
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 12,
    bodyColumns: 190,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'task-board',
  component: 'Pane',
  requestId: 'task-board',
  surface: 'terminal',
  viewport: { columns: 200, rows: 50, isFullscreen: true },
  props: {
    title: 'Tasks',
    isFocused: true,
    bodyColumns: 30,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const PLAN = {
  goal: 'Build the task-board mod',
  tasks: [
    { title: 'Read the mods docs', status: 'done', detail: 'Mods can draw a pane and a band.' },
    { title: 'Write register.js', status: 'in_progress', phase: 'coding' },
    { title: 'Write tests', status: 'pending' },
  ],
}

const NOW = 100 * DAY

// One session's stubs: a store shared through `saved`, a clock, the session's id and folder.
function stubSession(on: any, saved: Map<string, any>, opts: { id?: string; repo?: string | null; cwd?: string } = {}) {
  const clock = mock.clock(on, { now: NOW })
  const opened: any[] = []
  on('store.get', ($: any, e: any) => ({ value: saved.get(e.key) }))
  on('store.set', ($: any, e: any) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($: any, e: any) => {
    saved.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...saved.keys()] }))
  on('session.id', () => ({ value: opts.id ?? 'session-1' }))
  on('session.repo', () => ({ value: opts.repo === null ? null : { root: opts.repo ?? 'D:\\repo', remote: null, internal: false, name: 'repo' } }))
  on('session.cwd', () => ({ value: opts.cwd ?? 'D:\\repo' }))
  on('tool.register', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('ui.open', ($: any, e: any) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('session.start', () => ({ cwd: '/work' }))
  on('tool.call', () => ({ result: 'ok' }))
  on('turn.complete', () => ({ text: '' }))
  return { clock, opened }
}

async function start($: any) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
}

function record(id: string, ws: string, updatedAt: number, goal: string, tasks: any[]) {
  return { sessionId: id, workspace: ws, updatedAt, goal, tasks: tasks.map((t) => ({ ops: [], ...t })) }
}

test('the pane opens at start at 15% of the terminal with a transparent background', async ($, on) => {
  const { clock, opened } = stubSession(on, new Map())
  await start($)
  await $.ui.mount(BAND)
  await clock.advance(3000)
  expect(opened).toHaveLength(1)
  expect(opened[0].id).toBe('task-board')
  expect(opened[0].columns).toBe(30)
  expect(opened[0].backgroundColor).toBe('transparent')
  expect(opened[0].focus).toBeUndefined()
})

test('/board opens the pane with the keyboard', async ($, on) => {
  const { opened } = stubSession(on, new Map())
  await start($)
  await $.command.run({ command: 'board', args: '' })
  expect(opened[0].focus).toBe(true)
  expect(opened[0].backgroundColor).toBe('transparent')
})

test('the board tool fills this session and saves one record for it', async ($, on) => {
  const saved = new Map<string, any>()
  stubSession(on, saved)
  await start($)
  const answer = await $.tool.call({ tool: TOOL, ...PLAN })
  expect(answer.result).toBe('Board updated: 1/3 done.')

  const rec = saved.get('board:session-1')
  expect(rec.workspace).toBe('d:/repo')
  expect(rec.updatedAt).toBe(NOW)
  expect(rec.tasks).toHaveLength(3)

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Build the task-board mod' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
})

test('the same board sent twice gives the same record', async ($, on) => {
  const saved = new Map<string, any>()
  stubSession(on, saved)
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  const first = JSON.stringify(saved.get('board:session-1'))
  await $.tool.call({ tool: TOOL, ...PLAN })
  expect(JSON.stringify(saved.get('board:session-1'))).toBe(first)
})

test('other sessions of the same workspace show, and other workspaces do not', async ($, on) => {
  const saved = new Map<string, any>([
    ['board:s-a', record('s-a', 'd:/repo', NOW - 5 * 60 * 1000, 'Fix the login bug', [{ title: 'Find the cause', status: 'in_progress', phase: 'researching' }])],
    ['board:s-b', record('s-b', 'd:/other', NOW, 'Unrelated work', [{ title: 'Hidden task', status: 'pending' }])],
    ['board:s-old', record('s-old', 'd:/repo', NOW - 10 * DAY, 'Too old to show', [{ title: 'Old', status: 'done' }])],
  ])
  stubSession(on, saved)
  await start($)

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Fix the login bug' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  0/1 done · 5m ago' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Unrelated work' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'Too old to show' })).toBeUndefined()

  // Folded at first. Pressing the header shows its tasks.
  expect(await pane.find({ type: 'Text', text: 'Find the cause' })).toBeUndefined()
  await pane.press({ key: 's:s-a' })
  expect(await pane.find({ type: 'Text', text: 'Find the cause' })).toBeDefined()
})

test('a board written by another session shows after the next refresh', async ($, on) => {
  const saved = new Map<string, any>()
  const { clock } = stubSession(on, saved)
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Parallel work' })).toBeUndefined()

  saved.set('board:s-new', record('s-new', 'd:/repo', NOW, 'Parallel work', [{ title: 'Step', status: 'pending' }]))
  await clock.advance(3000)
  expect(await pane.find({ type: 'Text', text: 'Parallel work' })).toBeDefined()
})

test('records older than 30 days and the 0.2 index are deleted', async ($, on) => {
  const saved = new Map<string, any>([
    ['board:s-ancient', record('s-ancient', 'd:/repo', NOW - 40 * DAY, 'Ancient', [{ title: 'x', status: 'done' }])],
    ['board:s-v02', { goal: 'No timestamp', tasks: [] }],
    ['sessions', ['s-v02']],
  ])
  stubSession(on, saved)
  await start($)
  expect([...saved.keys()]).toEqual([])
})

test('outside a git repository the workspace is the session folder', async ($, on) => {
  const saved = new Map<string, any>()
  stubSession(on, saved, { repo: null, cwd: 'D:\\notes\\' })
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  expect(saved.get('board:session-1').workspace).toBe('d:/notes')
})

test('the active task shows its phase, the live activity, and its last tool calls', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Read', file_path: 'D:/repo/docs/api.md' })
  await $.tool.call({ tool: 'Edit', file_path: 'D:/repo/hooks/register.js', old_string: 'a', new_string: 'b' })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: '   coding · editing register.js' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /· reading api\.md/ })).toBeDefined()
})

test('pressing a task expands its detail and a finished board keeps every task', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'ok', durationMs: 0, isAborted: false })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: '   Mods can draw a pane and a band.' })).toBeUndefined()
  await pane.press({ key: 't:session-1:0' })
  expect(await pane.find({ type: 'Text', text: '   Mods can draw a pane and a band.' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
})

test('tool calls and times stay with a task when Claude resends the board', async ($, on) => {
  const { clock } = stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', description: 'Run tests' })
  await clock.advance(65000)
  await $.tool.call({
    tool: TOOL,
    goal: PLAN.goal,
    tasks: [PLAN.tasks[0], { title: 'Write register.js', status: 'done' }, { title: 'Write tests', status: 'in_progress', phase: 'testing' }],
  })

  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 't:session-1:1' })
  expect(await pane.find({ type: 'Text', text: /· running Run tests/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  1m 5s' })).toBeDefined()
})

test('the band shows the current task in one line and opens the pane', async ($, on) => {
  const { opened } = stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Grep', pattern: 'ui.open' })

  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: ' coding · searching ui.open' })).toBeDefined()
  await band.press({ key: 'open-board' })
  expect(opened.at(-1).focus).toBe(true)
})

test('a bad board is refused and the old board stays', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  const answer = await $.tool.call({ tool: TOOL, goal: 'x', tasks: [{ title: 'Bad', status: 'started' }] })
  expect(answer.result).toBe('Board not changed: status must be one of pending, in_progress, done, blocked.')
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Write register.js' })).toBeDefined()
})

test('this session loads its own board again on resume', async ($, on) => {
  const saved = new Map<string, any>([['board:session-1', record('session-1', 'd:/repo', NOW, 'Old work', [{ title: 'Keep me', status: 'pending' }])]])
  stubSession(on, saved)
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Keep me' })).toBeDefined()
})
