import { expect, mock, test } from 'claude-code/testing'

const TOOL = 'mcp__task-board__board'
const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY
const HOME = 'C:\\Users\\me'
const CLAUDE = HOME + '\\.claude'
const DEVSPACE = 'D:\\businet\\pulso-devspace'
const REPO = DEVSPACE + '\\repos\\api'

const BAND = {
  plugin: 'task-board',
  component: 'AbovePrompt',
  surface: 'terminal',
  viewport: { columns: 200, rows: 50, isFullscreen: true },
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 12, bodyColumns: 190, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

const PANE = {
  plugin: 'task-board',
  component: 'Pane',
  requestId: 'task-board',
  surface: 'terminal',
  viewport: { columns: 200, rows: 50, isFullscreen: true },
  props: { title: 'Tasks', isFocused: true, bodyColumns: 30, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// The plan as Claude builds it now: small operations, not a whole list.
const PLAN = [
  { op: 'goal', goal: 'Build the task-board mod' },
  { op: 'add', title: 'Read the mods docs', status: 'done', detail: 'Mods can draw a pane and a band.' },
  { op: 'add', title: 'Write register.js', status: 'in_progress', phase: 'coding' },
  { op: 'add', title: 'Write tests' },
]

const key = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

// A fake disk: path → { text, mtimeMs }. Folders are the prefixes of the paths.
function fakeDisk(files: Record<string, { text: string; mtimeMs?: number }>) {
  return new Map(Object.entries(files).map(([p, f]) => [key(p), { text: f.text, mtimeMs: f.mtimeMs ?? NOW, name: p.split('\\').pop()! }]))
}

type Opts = { cwd?: string; id?: string | { current: string }; disk?: Map<string, any>; saved?: Map<string, any>; diffs?: any[][]; env?: Record<string, string> }

function stubSession(on: any, opts: Opts = {}) {
  const clock = mock.clock(on, { now: NOW })
  const saved = opts.saved ?? new Map<string, any>()
  const disk = opts.disk ?? fakeDisk({})
  const cwd = opts.cwd ?? REPO
  const calls = { opened: [] as any[], toasts: [] as string[], loaded: [] as string[], filled: [] as string[], runs: [] as string[][], asked: [] as string[] }
  const diffs = opts.diffs ?? [[]]
  let diffCall = 0
  mock.env(on, opts.env ?? { USERPROFILE: HOME })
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
  // `id` can be an object, so a test can move the session to another id the way /clear or /resume does.
  on('session.id', () => ({ value: typeof opts.id === 'object' ? opts.id.current : opts.id ?? 'self' }))
  on('session.cwd', () => ({ value: cwd }))
  on('fs.read', ($: any, e: any) => {
    const file = disk.get(key(e.path))
    if (!file) return { deny: 'ENOENT' }
    const bytes = new TextEncoder().encode(file.text)
    const part = e.offset !== undefined ? bytes.slice(e.offset, e.offset + (e.length ?? bytes.length)) : bytes
    return { value: new TextDecoder().decode(part) }
  })
  on('fs.exists', ($: any, e: any) => ({ value: disk.has(key(e.path)) }))
  on('fs.list', ($: any, e: any) => {
    const dir = key(e.path) + '\\'
    const seen = new Map<string, any>()
    for (const [p, f] of disk) {
      if (!p.startsWith(dir)) continue
      const rest = p.slice(dir.length).split('\\')
      if (rest.length === 1) seen.set(rest[0], { name: f.name, kind: 'file', size: new TextEncoder().encode(f.text).length, mtimeMs: f.mtimeMs, isLink: false })
      else if (!seen.has(rest[0])) seen.set(rest[0], { name: rest[0], kind: 'dir', size: 0, mtimeMs: NOW, isLink: false })
    }
    return { value: [...seen.values()] }
  })
  on('fs.remove', ($: any, e: any) => {
    disk.delete(key(e.path))
    return { value: undefined }
  })
  on('vcs.detect', () => ({ vcs: 'git', root: REPO, mainRoot: null, revision: 'abc', branch: 'main', defaultBranch: 'main', remote: null }))
  on('vcs.diff', () => ({ base: 'abc', files: diffs[Math.min(diffCall++, diffs.length - 1)] }))
  on('tool.register', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('ui.open', ($: any, e: any) => {
    calls.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.toast', ($: any, e: any) => {
    calls.toasts.push(e.text)
    return { value: undefined }
  })
  on('session.load', ($: any, e: any) => {
    calls.loaded.push(e.id)
    return { skip: 'test' }
  })
  on('prompt.fill', ($: any, e: any) => {
    calls.filled.push(e.text)
    return { isFilled: true }
  })
  on('process.run', ($: any, e: any) => {
    calls.runs.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('session.start', () => ({ cwd }))
  on('tool.call', ($: any, e: any) => {
    if (e.tool === 'AskUserQuestion') {
      calls.asked.push(e.questions[0].question)
      return { result: { answers: { [e.questions[0].question]: 'Delete' } } }
    }
    return { result: 'ok' }
  })
  on('turn.complete', () => ({ text: '' }))
  return { clock, saved, disk, calls }
}

async function start($: any) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
}

const HERDR = HOME + '\\.config\\herdr-app\\shared.json'
const HERDR_FILE = { text: JSON.stringify({ workspaces: [{ name: 'bussinet', roots: ['d:\\businet'] }, { name: 'personal', roots: ['d:\\personal'] }] }) }
const transcripts = (cwd: string) => CLAUDE + '\\projects\\' + cwd.replace(/[^a-zA-Z0-9]/g, '-')
const runningFile = (pid: number, sessionId: string, cwd: string) => ({ [CLAUDE + '\\sessions\\' + pid + '.json']: { text: JSON.stringify({ pid, sessionId, cwd, name: 'n', status: 'idle' }) } })

function record(sessionId: string, cwd: string, tasks: any[], goal = 'Old goal', updatedAt = NOW - DAY) {
  return { sessionId, cwd, name: null, updatedAt, goal, nextId: tasks.length + 1, tasks: tasks.map((t, i) => ({ id: 'T' + (i + 1), ops: [], ...t })) }
}

test('the pane opens at start at 15% with a transparent background', async ($, on) => {
  const { clock, calls } = stubSession(on)
  await start($)
  await $.ui.mount(BAND)
  await clock.advance(3000)
  expect(calls.opened[0]).toEqual({ id: 'task-board', title: 'Tasks', backgroundColor: 'transparent', columns: 30 })
})

test('the tool answers each operation and the board with ids', async ($, on) => {
  stubSession(on)
  await start($)
  const answer = await $.tool.call({ tool: TOOL, ops: PLAN })
  expect(answer.result.split('\n')).toEqual([
    'goal set', 'added T1', 'added T2', 'added T3', '',
    'Goal: Build the task-board mod', 'T1 ✔ Read the mods docs', 'T2 ◉ Write register.js [coding]', 'T3 ○ Write tests',
  ])
  const next = await $.tool.call({ tool: TOOL, ops: [{ op: 'update', id: 'T2', status: 'done' }, { op: 'update', id: 'T3', status: 'in_progress', phase: 'testing' }] })
  expect(next.result).toContain('T3 ◉ Write tests [testing]')
})

test('a bad operation changes nothing and says why', async ($, on) => {
  const { saved } = stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ops: PLAN })
  const before = JSON.stringify(saved.get('board:self'))
  const answer = await $.tool.call({ tool: TOOL, ops: [{ op: 'update', id: 'T1', status: 'pending' }, { op: 'remove', id: 'T7' }] })
  expect(answer.result).toBe('Nothing changed. op 2 (remove): no task T7.')
  expect(JSON.stringify(saved.get('board:self'))).toBe(before)
})

test('the current session box lists the plan with ids and the live activity', async ($, on) => {
  stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ops: PLAN })
  await $.tool.call({ tool: 'Read', file_path: REPO + '\\docs\\api.md' })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Current session' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  T3' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  coding · reading api.md' })).toBeDefined()
})

test('a finished task shows the git changes made while it ran', async ($, on) => {
  const before = [{ path: 'a.js', added: 1, removed: 0, isUntracked: false, isBinary: false, renamedFrom: null }]
  const after = [
    { path: 'a.js', added: 11, removed: 4, isUntracked: false, isBinary: false, renamedFrom: null },
    { path: 'new.js', added: 20, removed: 0, isUntracked: true, isBinary: false, renamedFrom: null },
  ]
  stubSession(on, { diffs: [before, after] })
  await start($)
  await $.tool.call({ tool: TOOL, ops: [{ op: 'add', title: 'Code it', status: 'in_progress' }] })
  await $.tool.call({ tool: TOOL, ops: [{ op: 'update', id: 'T1', status: 'done' }] })

  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 'c:T1' })
  expect(await pane.find({ type: 'Text', text: '  1 modified · 1 added · +30 −4' })).toBeDefined()
})

function item(id: string, cwd: string, title: string, extra: any = {}) {
  return { id, title, createdAt: NOW - DAY, origin: { sessionId: 'old-session', cwd, name: 'Login work' }, ...extra }
}

test('defer puts a task off into the global pending list, and the box shows it', async ($, on) => {
  const { saved } = stubSession(on, { disk: fakeDisk({ [HERDR]: HERDR_FILE }) })
  await start($)
  await $.tool.call({ tool: TOOL, ops: PLAN })
  const answer = await $.tool.call({ tool: TOOL, ops: [{ op: 'defer', id: 'T3', detail: 'Needs the fixtures first.' }] })
  const id = /deferred T3 as (P\w{4})/.exec(answer.result)![1]
  expect(saved.get('pending:' + id)).toEqual({ id, title: 'Write tests', createdAt: NOW, origin: { sessionId: 'self', cwd: REPO, name: 'Build the task-board mod' }, detail: 'Needs the fixtures first.' })
  expect(saved.get('board:self').tasks.map((t: any) => t.id)).toEqual(['T1', 'T2'])

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
  // The origin shows only when the item is expanded.
  expect(await pane.find({ type: 'Text', text: /from Build the task-board mod/ })).toBeUndefined()
  await pane.press({ key: 'p:' + id })
  expect(await pane.find({ type: 'Text', text: '  from Build the task-board mod · now' })).toBeDefined()
})

test('pending follows the scope: a repo sees its own items, a devspace also sees its repos', async ($, on) => {
  const saved = new Map<string, any>([
    ['pending:P0001', item('P0001', REPO, 'Item of this repo')],
    ['pending:P0002', item('P0002', DEVSPACE + '\\repos\\web', 'Item of another repo')],
  ])
  stubSession(on, { saved, disk: fakeDisk({ [HERDR]: HERDR_FILE }) })
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Pending in api' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Item of this repo' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Item of another repo' })).toBeUndefined()
})

test('from a devspace the tool lists the pending items of its repos', async ($, on) => {
  const saved = new Map<string, any>([['pending:P0002', item('P0002', DEVSPACE + '\\repos\\web', 'Item of another repo', { detail: 'Context here.' })]])
  stubSession(on, { saved, cwd: DEVSPACE, disk: fakeDisk({ [HERDR]: HERDR_FILE }) })
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Pending in pulso-devspace' })).toBeDefined()
  const answer = await $.tool.call({ tool: TOOL, ops: [{ op: 'list', scope: 'pending' }] })
  expect(answer.result.split('\n')[0]).toBe('P0002 Item of another repo — Context here.')
})

test('Work on it here takes an item into this board, and Done closes one', async ($, on) => {
  const saved = new Map<string, any>([
    ['pending:P0001', item('P0001', REPO, 'Add the endpoint', { detail: 'POST /orders' })],
    ['pending:P0002', item('P0002', REPO, 'Old idea')],
  ])
  const { calls } = stubSession(on, { saved })
  await start($)
  const pane = await $.ui.mount(PANE)

  await pane.press({ key: 'p:P0001' })
  await pane.press({ key: 'p-work:P0001' })
  expect(calls.filled[0]).toBe('Work on task T1 of the board: Add the endpoint. POST /orders')
  expect(saved.has('pending:P0001')).toBe(false)
  expect(saved.get('board:self').tasks[0].title).toBe('Add the endpoint')

  await pane.press({ key: 'p:P0002' })
  await pane.press({ key: 'p-done:P0002' })
  expect(saved.has('pending:P0002')).toBe(false)
  expect(await pane.find({ type: 'Text', text: /^Nothing put off for later/ })).toBeDefined()
})

test('an empty Pending shows one text, and no field', async ($, on) => {
  stubSession(on)
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Nothing put off for later. Tell Claude to leave something for later.' })).toBeDefined()
  expect(await pane.find({ type: 'Input' })).toBeUndefined()
})

test('the sessions box puts this session first, then the newest, and hides claude -p runs', async ($, on) => {
  const dir = transcripts(REPO)
  const at = (iso: string, rest: string) => '{"type":"mode","timestamp":"' + iso + '","entrypoint":"cli"}\n{"type":"user"}\n' + rest + '\n'
  const disk = fakeDisk({
    [dir + '\\self.jsonl']: { text: at('2026-01-01T00:00:00Z', '{"type":"ai-title","aiTitle":"Zeta work"}'), mtimeMs: NOW },
    [dir + '\\b.jsonl']: { text: at('2026-03-01T00:00:00Z', '{"type":"ai-title","aiTitle":"beta"}'), mtimeMs: NOW - 9 * DAY },
    [dir + '\\a.jsonl']: { text: at('2026-02-01T00:00:00Z', '{"type":"custom-title","customTitle":"Alpha"}'), mtimeMs: NOW - 2 * DAY },
    [dir + '\\o.jsonl']: { text: at('2026-04-01T00:00:00Z', '{"type":"last-prompt","lastPrompt":"Open one, with no title"}'), mtimeMs: NOW },
    [dir + '\\p.jsonl']: { text: '{"type":"mode","timestamp":"2026-05-01T00:00:00Z","entrypoint":"sdk-cli"}\n{"type":"last-prompt","lastPrompt":"A test run"}\n' },
    ...runningFile(7, 'o', REPO),
  })
  stubSession(on, { disk })
  await start($)

  const pane = await $.ui.mount(PANE)
  const drawn = JSON.stringify(await pane.drawn())
  const order = ['Zeta work', 'Open one, with no title', 'beta', 'Alpha'].map((n) => drawn.indexOf('"' + n + '"'))
  expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true)
  expect(drawn.includes('A test run')).toBe(false)
  expect(await pane.find({ type: 'Text', text: 'Sessions here' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  this session' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  open' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  closed 2d ago' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '◆ ' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '◈ ' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '◇ ' })).toBeDefined()
})

test('the boxes take 30%, 30% and 40% of the pane, with the title in the top border', async ($, on) => {
  stubSession(on)
  await start($)
  const pane = await $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 40 } } })
  const tree: any = await pane.drawn()
  expect(tree.children.map((c: any) => c.props.height)).toEqual([12, 12, 16])
  expect(await pane.find({ type: 'Text', text: '╭─ ' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Current session' })).toBeDefined()
})

test('the wheel scrolls only the box under the pointer', async ($, on) => {
  const dir = transcripts(REPO)
  const files: Record<string, { text: string; mtimeMs?: number }> = {}
  for (let i = 0; i < 12; i++) files[dir + '\\s' + i + '.jsonl'] = { text: '{"type":"mode","timestamp":"2026-01-' + String(10 + i) + 'T00:00:00Z","entrypoint":"cli"}\n{"type":"user"}\n{"type":"ai-title","aiTitle":"Session ' + i + '"}\n' }
  stubSession(on, { disk: fakeDisk(files) })
  await start($)
  const small = { ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 30 } } }
  const pane = await $.ui.mount(small)
  expect(await pane.find({ type: 'Text', text: 'Session 11' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /↓ \d+ more/ })).toBeDefined()

  // The sessions box starts at row 18 (9 + 9). A wheel tick over it moves that box only.
  await $.ui.scroll({ component: 'Pane', requestId: 'task-board', offset: 0, by: 3, bodyRows: 30, contentRows: 30, origin: { kind: 'person' }, pointer: { column: 2, row: 20 } })
  expect(await pane.find({ type: 'Text', text: 'Session 11' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /↑ 3/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'No plan yet.' })).toBeDefined()
})

test('a closed session can be resumed, opened in a tab, or deleted', async ($, on) => {
  const dir = transcripts(REPO)
  const disk = fakeDisk({
    [dir + '\\old.jsonl']: { text: '{"type":"user"}\n{"type":"custom-title","customTitle":"Backup de MongoDB"}\n', mtimeMs: NOW - 2 * DAY },
    [dir + '\\old\\subagents\\a.jsonl']: { text: '{}' },
  })
  const { calls } = stubSession(on, { disk })
  await start($)

  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 's:old' })
  await pane.press({ key: 'resume:old' })
  expect(calls.loaded).toEqual(['old'])
  expect(calls.toasts).toEqual(['Not resumed: test'])
  await pane.press({ key: 'tab:old' })
  expect(calls.runs[0].slice(0, 3)).toEqual(['wt', '-w', '0'])

  await pane.press({ key: 'delete:old' })
  expect(calls.asked[0]).toContain('Backup de MongoDB')
  expect(disk.has(key(dir + '\\old.jsonl'))).toBe(false)
  expect(disk.has(key(dir + '\\old\\subagents\\a.jsonl'))).toBe(false)
  expect(await pane.find({ type: 'Text', text: 'Backup de MongoDB' })).toBeUndefined()
})

test('in herdr, Open in new tab asks herdr for a tab that resumes the session', async ($, on) => {
  const dir = transcripts(REPO)
  const disk = fakeDisk({ [dir + '\\old.jsonl']: { text: '{"type":"user"}\n{"type":"ai-title","aiTitle":"Old work"}\n' } })
  const { calls } = stubSession(on, { disk, env: { USERPROFILE: HOME, TERM_PROGRAM: 'herdr' } })
  await start($)
  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 's:old' })
  await pane.press({ key: 'tab:old' })
  expect(calls.runs[0]).toEqual(['herdr-app', 'do', 'tab.new', '--name', 'Old work', '--folder', REPO, '--argv', '["claude","--resume","old"]'])
})

test('a board saved by version 0.4 gets ids when it loads', async ($, on) => {
  const saved = new Map<string, any>([['board:self', { sessionId: 'self', cwd: REPO, updatedAt: NOW, goal: 'g', tasks: [{ title: 'Old style', status: 'pending', ops: [] }] }]])
  stubSession(on, { saved })
  await start($)
  const answer = await $.tool.call({ tool: TOOL, ops: [{ op: 'update', id: 'T1', status: 'done' }] })
  expect(answer.result).toContain('T1 ✔ Old style')
})

test('the band shows the current task in one line and opens the pane', async ($, on) => {
  const { calls } = stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ops: PLAN })
  await $.tool.call({ tool: 'Grep', pattern: 'ui.open' })
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: ' coding · searching ui.open' })).toBeDefined()
  await band.press({ key: 'open-board' })
  expect(calls.opened.at(-1).focus).toBe(true)
})

test('after /clear or /resume the board follows the new session id, without the settings hook event', async ($, on) => {
  const id = { current: 'first' }
  const saved = new Map<string, any>([['board:resumed', record('resumed', REPO, [{ title: 'Resumed task', status: 'pending' }])]])
  const { clock } = stubSession(on, { id, saved })
  await start($)
  await $.tool.call({ tool: TOOL, ops: [{ op: 'add', title: 'First task' }] })
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'First task' })).toBeDefined()

  // The conversation moves to another session id. The timer notices it and loads that board.
  id.current = 'resumed'
  await clock.advance(3000)
  expect(await pane.find({ type: 'Text', text: 'Resumed task' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'First task' })).toBeUndefined()

  // A board call right after the move writes to the new session, never to the old one.
  id.current = 'cleared'
  await $.tool.call({ tool: TOOL, ops: [{ op: 'add', title: 'After clear' }] })
  expect(saved.get('board:cleared').tasks.map((t: any) => t.title)).toEqual(['After clear'])
  expect(saved.get('board:first').tasks.map((t: any) => t.title)).toEqual(['First task'])
})

test('a session nobody wrote in is left out of the list', async ($, on) => {
  const dir = transcripts(REPO)
  const disk = fakeDisk({
    [dir + '\\real.jsonl']: { text: '{"type":"user"}\n{"type":"ai-title","aiTitle":"Real work"}\n' },
    [dir + '\\empty.jsonl']: { text: '{"type":"mode"}\n{"type":"permission-mode"}\n' },
  })
  stubSession(on, { disk })
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Real work' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'empty' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'Sessions here' })).toBeDefined()
})
