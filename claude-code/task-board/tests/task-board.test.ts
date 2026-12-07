import { expect, test } from 'claude-code/testing'

const TOOL = 'mcp__task-board__board'

function band(isWorking: boolean) {
  return {
    plugin: 'task-board',
    component: 'AbovePrompt',
    surface: 'terminal',
    viewport: { columns: 100, rows: 30, isFullscreen: false },
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking,
      maxRows: 12,
      bodyColumns: 95,
      scroll: { offset: 0, bodyRows: 12 },
      view: {},
    },
  } as const
}

const PLAN = {
  goal: 'Build the task-board mod',
  tasks: [
    { title: 'Read the mods docs', status: 'done' },
    { title: 'Write register.js', status: 'in_progress', phase: 'coding' },
    { title: 'Write tests', status: 'pending' },
  ],
}

// Stubs every test needs: a store kept in a Map, a session id, and the tool registration.
function stubSession(on: any, saved: Map<string, unknown>, id = 'session-1') {
  on('store.get', ($: any, e: any) => ({ value: saved.get(e.key) }))
  on('store.set', ($: any, e: any) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($: any, e: any) => {
    saved.delete(e.key)
    return { value: undefined }
  })
  on('session.id', () => ({ value: id }))
  on('tool.register', () => ({ value: undefined }))
  on('session.start', () => ({ cwd: '/work' }))
  on('tool.call', () => ({ result: 'ok' }))
  on('turn.complete', () => ({ text: '' }))
}

test('the board tool fills the band with the plan and the live activity', async ($, on) => {
  stubSession(on, new Map())
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

  const answer = await $.tool.call({ tool: TOOL, ...PLAN })
  expect(answer.result).toBe('Board updated: 1/3 done.')

  await $.tool.call({ tool: 'Edit', file_path: 'D:/repo/hooks/register.js', old_string: 'a', new_string: 'b' })

  const ui = await $.ui.mount(band(true))
  expect(await ui.find({ type: 'Text', text: '· Build the task-board mod' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Write register.js' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'coding · editing register.js' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
})

test('the activity clears when the turn ends', async ($, on) => {
  stubSession(on, new Map())
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', description: 'Run tests' })
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'ok', durationMs: 0, isAborted: false })

  const ui = await $.ui.mount(band(true))
  expect(await ui.find({ type: 'Text', text: 'coding' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /running/ })).toBeUndefined()
})

test('a bad board is refused and the old board stays', async ($, on) => {
  stubSession(on, new Map())
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.tool.call({ tool: TOOL, ...PLAN })

  const answer = await $.tool.call({ tool: TOOL, goal: 'x', tasks: [{ title: 'Bad', status: 'started' }] })
  expect(answer.result).toBe('Board not changed: status must be one of pending, in_progress, done, blocked.')

  const ui = await $.ui.mount(band(false))
  expect(await ui.find({ type: 'Text', text: 'Write register.js' })).toBeDefined()
})

test('a finished board shrinks to one line when Claude is idle', async ($, on) => {
  stubSession(on, new Map())
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.tool.call({
    tool: TOOL,
    goal: 'Ship it',
    tasks: [
      { title: 'Build', status: 'done' },
      { title: 'Test', status: 'done' },
    ],
  })

  const ui = await $.ui.mount(band(false))
  expect(await ui.find({ type: 'Text', text: '2/2 done' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Build' })).toBeUndefined()
})

test('the board is saved per session and loads again on resume', async ($, on) => {
  const saved = new Map<string, unknown>([['board:session-1', { goal: 'Old work', tasks: [{ title: 'Keep me', status: 'pending' }] }]])
  stubSession(on, saved)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

  const ui = await $.ui.mount(band(false))
  expect(await ui.find({ type: 'Text', text: 'Keep me' })).toBeDefined()

  await $.tool.call({ tool: TOOL, ...PLAN })
  expect((saved.get('board:session-1') as any).tasks).toHaveLength(3)
  expect(saved.get('sessions')).toEqual(['session-1'])
})

test('no board draws nothing', async ($, on) => {
  stubSession(on, new Map())
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount(band(true))
  expect(await ui.find({ type: 'Text', text: /Tasks/ })).toBeUndefined()
})
