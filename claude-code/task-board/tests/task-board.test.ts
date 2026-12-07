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
  props: { title: 'Tasks', isFocused: true, bodyColumns: 30, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const PLAN = {
  goal: 'Build the task-board mod',
  tasks: [
    { title: 'Read the mods docs', status: 'done', detail: 'Mods can draw a pane and a band.' },
    { title: 'Write register.js', status: 'in_progress', phase: 'coding' },
    { title: 'Write tests', status: 'pending' },
  ],
}

const key = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

// A fake disk: path → { text, mtimeMs }. Folders are the prefixes of the paths.
function fakeDisk(files: Record<string, { text: string; mtimeMs?: number }>) {
  const disk = new Map(Object.entries(files).map(([p, f]) => [key(p), { text: f.text, mtimeMs: f.mtimeMs ?? NOW, name: p.split('\\').pop()! }]))
  return disk
}

type Opts = { cwd?: string; id?: string; disk?: Map<string, any>; saved?: Map<string, any>; diffs?: any[][]; env?: Record<string, string> }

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
  on('session.id', () => ({ value: opts.id ?? 'self' }))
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

function record(sessionId: string, cwd: string, tasks: any[], goal = 'Old goal', updatedAt = NOW - DAY) {
  return { sessionId, cwd, name: null, updatedAt, goal, tasks: tasks.map((t) => ({ ops: [], ...t })) }
}

test('the pane opens at start at 15% with a transparent background', async ($, on) => {
  const { clock, calls } = stubSession(on)
  await start($)
  await $.ui.mount(BAND)
  await clock.advance(3000)
  expect(calls.opened[0]).toEqual({ id: 'task-board', title: 'Tasks', backgroundColor: 'transparent', columns: 30 })
})

test('the current session box lists the plan and the live activity', async ($, on) => {
  stubSession(on)
  await start($)
  const answer = await $.tool.call({ tool: TOOL, ...PLAN })
  expect(answer.result).toBe('Board updated: 1/3 done.')
  await $.tool.call({ tool: 'Read', file_path: REPO + '\\docs\\api.md' })

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Current session' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Write tests' })).toBeDefined()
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
  await $.tool.call({ tool: TOOL, goal: 'g', tasks: [{ title: 'Code it', status: 'in_progress' }] })
  await $.tool.call({ tool: TOOL, goal: 'g', tasks: [{ title: 'Code it', status: 'done' }] })

  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 'c:0' })
  expect(await pane.find({ type: 'Text', text: '  1 modified · 1 added · +30 −4' })).toBeDefined()
})

test('the pending box shows tasks closed sessions left in this repo', async ($, on) => {
  const saved = new Map<string, any>([
    ['board:old', record('old', REPO, [{ title: 'Add the endpoint', status: 'pending', detail: 'POST /orders' }, { title: 'Finished', status: 'done' }])],
    ['board:elsewhere', record('elsewhere', DEVSPACE + '\\repos\\web', [{ title: 'Other repo task', status: 'pending' }])],
  ])
  const { calls } = stubSession(on, { saved, disk: fakeDisk({ [HERDR]: HERDR_FILE }) })
  await start($)

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'repo api' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Add the endpoint' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Finished' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'Other repo task' })).toBeUndefined()

  await pane.press({ key: 'p:old:0' })
  await pane.press({ key: 'p-work:old:0' })
  expect(calls.filled[0]).toContain('Add the endpoint. POST /orders')
  await pane.press({ key: 'p-dismiss:old:0' })
  expect(await pane.find({ type: 'Text', text: 'Add the endpoint' })).toBeUndefined()
})

test('from a devspace, the pending box also shows its repos', async ($, on) => {
  const saved = new Map<string, any>([['board:old', record('old', DEVSPACE + '\\repos\\web', [{ title: 'Other repo task', status: 'pending' }])]])
  stubSession(on, { saved, cwd: DEVSPACE, disk: fakeDisk({ [HERDR]: HERDR_FILE }) })
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'devspace pulso-devspace and its repos' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'Other repo task' })).toBeDefined()
})

test('a running session is not pending work', async ($, on) => {
  const saved = new Map<string, any>([['board:busy', record('busy', REPO, [{ title: 'Being done now', status: 'in_progress' }])]])
  const disk = fakeDisk({ [CLAUDE + '\\sessions\\123.json']: { text: JSON.stringify({ pid: 123, sessionId: 'busy', cwd: REPO, name: 'busy one', status: 'busy' }) } })
  stubSession(on, { saved, disk })
  await start($)
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Being done now' })).toBeUndefined()
})

test('the sessions box lists this folder\'s sessions with their titles', async ($, on) => {
  const dir = transcripts(REPO)
  const disk = fakeDisk({
    [dir + '\\self.jsonl']: { text: '{"type":"ai-title","aiTitle":"This work"}\n', mtimeMs: NOW },
    [dir + '\\old.jsonl']: { text: '{"type":"user"}\n{"type":"custom-title","customTitle":"Backup de MongoDB"}\n', mtimeMs: NOW - 2 * DAY },
    [dir + '\\old\\subagents\\a.jsonl']: { text: '{}' },
  })
  const { calls } = stubSession(on, { disk })
  await start($)

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Backup de MongoDB' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  closed 2d ago' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '  this session' })).toBeDefined()
  // Sessions use diamonds, so they never look like the task circles.
  expect(await pane.find({ type: 'Text', text: '◈ ' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '◇ ' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /●|○/ })).toBeUndefined()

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
  const disk = fakeDisk({ [dir + '\\old.jsonl']: { text: '{"type":"ai-title","aiTitle":"Old work"}\n' } })
  const { calls } = stubSession(on, { disk, env: { USERPROFILE: HOME, TERM_PROGRAM: 'herdr' } })
  await start($)
  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 's:old' })
  await pane.press({ key: 'tab:old' })
  expect(calls.runs[0]).toEqual(['herdr-app', 'do', 'tab.new', '--name', 'Old work', '--folder', REPO, '--argv', '["claude","--resume","old"]'])
})

test('a board sent twice gives the same record', async ($, on) => {
  const { saved } = stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  const first = JSON.stringify(saved.get('board:self'))
  await $.tool.call({ tool: TOOL, ...PLAN })
  expect(JSON.stringify(saved.get('board:self'))).toBe(first)
  expect(saved.get('board:self').cwd).toBe(REPO)
})

test('a bad board is refused and the old board stays', async ($, on) => {
  stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  const answer = await $.tool.call({ tool: TOOL, goal: 'x', tasks: [{ title: 'Bad', status: 'started' }] })
  expect(answer.result).toBe('Board not changed: status must be one of pending, in_progress, done, blocked.')
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: 'Write register.js' })).toBeDefined()
})

test('the band shows the current task in one line and opens the pane', async ($, on) => {
  const { calls } = stubSession(on)
  await start($)
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Grep', pattern: 'ui.open' })
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: ' coding · searching ui.open' })).toBeDefined()
  await band.press({ key: 'open-board' })
  expect(calls.opened.at(-1).focus).toBe(true)
})
