import { expect, mock, test } from 'claude-code/testing'

const TOOL = 'mcp__task-board__board'

const BAND = {
  plugin: 'task-board',
  component: 'AbovePrompt',
  surface: 'terminal',
  viewport: { columns: 160, rows: 40, isFullscreen: true },
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 12,
    bodyColumns: 150,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'task-board',
  component: 'Pane',
  requestId: 'task-board',
  surface: 'terminal',
  viewport: { columns: 160, rows: 40, isFullscreen: true },
  props: {
    title: 'Tasks',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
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

// Stubs every test needs: a store kept in a Map, a clock, a session id, and the registrations.
function stubSession(on: any, saved: Map<string, unknown>) {
  const clock = mock.clock(on, { now: 1000 })
  const opened: string[] = []
  on('store.get', ($: any, e: any) => ({ value: saved.get(e.key) }))
  on('store.set', ($: any, e: any) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($: any, e: any) => {
    saved.delete(e.key)
    return { value: undefined }
  })
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.register', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('ui.open', ($: any, e: any) => {
    opened.push(e.id)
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

test('the first board opens the pane and lists every task', async ($, on) => {
  const { opened } = stubSession(on, new Map())
  await start($)
  expect(opened).toEqual([])

  const answer = await $.tool.call({ tool: TOOL, ...PLAN })
  expect(answer.result).toBe('Board updated: 1/3 done.')
  expect(opened).toEqual(['task-board'])

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Build the task-board mod' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
})

test('the active task shows its phase, the live activity, and its last tool calls', async ($, on) => {
  const { clock } = stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Read', file_path: 'D:/repo/docs/api.md' })
  await $.tool.call({ tool: 'Edit', file_path: 'D:/repo/hooks/register.js', old_string: 'a', new_string: 'b' })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: '   coding · editing register.js' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /· reading api\.md/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /· editing register\.js/ })).toBeDefined()
})

test('pressing a finished task expands its detail', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: '   Mods can draw a pane and a band.' })).toBeUndefined()
  await pane.press({ key: 'task-0' })
  expect(await pane.find({ type: 'Text', text: '   Mods can draw a pane and a band.' })).toBeDefined()
  await pane.press({ key: 'task-0' })
  expect(await pane.find({ type: 'Text', text: '   Mods can draw a pane and a band.' })).toBeUndefined()
})

test('a finished board still lists every task in the pane', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  await $.tool.call({ tool: TOOL, goal: 'Ship it', tasks: [{ title: 'Build', status: 'done' }, { title: 'Test', status: 'done' }] })
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'ok', durationMs: 0, isAborted: false })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Build' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Test' })).toBeDefined()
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
  await pane.press({ key: 'task-1' })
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
  expect(await band.find({ type: 'Text', text: '1/3 done · /board' })).toBeDefined()
  await band.press({ key: 'open-board' })
  expect(opened).toEqual(['task-board', 'task-board'])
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

test('a saved board loads again on resume and the pane opens', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['board:session-1', { goal: 'Old work', tasks: [{ title: 'Keep me', status: 'pending', ops: [] }] }],
  ])
  const { opened } = stubSession(on, saved)
  await start($)
  expect(opened).toEqual(['task-board'])

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Keep me' })).toBeDefined()
  await $.tool.call({ tool: TOOL, ...PLAN })
  expect((saved.get('board:session-1') as any).tasks).toHaveLength(3)
  expect(saved.get('sessions')).toEqual(['session-1'])
})

test('no board draws nothing above the prompt', async ($, on) => {
  stubSession(on, new Map())
  await start($)
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: /done/ })).toBeUndefined()
})
