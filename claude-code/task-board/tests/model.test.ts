import { expect, test } from 'claude-code/testing'
import { applyOps, formatBoard, gitDelta, locate, normalizeBoard, parseTitles, pendingInScope, projectDirName, sessionName, snapshotOf } from '../hooks/model.js'

const WORKSPACES = [
  { name: 'personal', roots: ['d:\\personal'] },
  { name: 'bussinet', roots: ['d:\\businet'] },
]

test('a folder in <devspace>/repos/<name> is a repo, and its scope is the repo', () => {
  const p = locate('D:\\businet\\pulso-devspace\\repos\\api\\src', WORKSPACES, 'D:\\businet\\pulso-devspace')
  expect(p.level).toBe('repo')
  expect(p.workspace).toBe('bussinet')
  expect(p.scope).toEqual(['d:\\businet\\pulso-devspace\\repos\\api'])
})

test('a devspace covers itself and its repos', () => {
  const p = locate('D:\\businet\\pulso-devspace\\docs', WORKSPACES, 'D:\\businet\\pulso-devspace')
  expect(p.level).toBe('devspace')
  expect(p.scope).toEqual(['d:\\businet\\pulso-devspace'])
})

test('outside a devspace the scope is the whole workspace', () => {
  const p = locate('D:\\personal\\agent-plugins', WORKSPACES, null)
  expect(p.level).toBe('workspace')
  expect(p.scope).toEqual(['d:\\personal'])
})

test('a folder in no workspace covers only itself', () => {
  expect(locate('C:\\tmp\\x', WORKSPACES, null).scope).toEqual(['c:\\tmp\\x'])
})

test('the transcript folder name replaces every other character with a dash', () => {
  expect(projectDirName('D:\\personal')).toBe('D--personal')
  expect(projectDirName('D:\\repo\\.orca\\límite')).toBe('D--repo--orca-l-mite')
})

test('the newest custom title beats the AI title', () => {
  const text = [
    '{"type":"ai-title","aiTitle":"First idea"}',
    '{"type":"user","message":"x"}',
    '{"type":"ai-title","aiTitle":"Better \\"idea\\""}',
  ].join('\n')
  const found = parseTitles(text)
  expect(found.ai).toBe('Better "idea"')
  const later = parseTitles('{"type":"custom-title","customTitle":"Backup de MongoDB","sessionId":"x"}', found)
  expect(sessionName(later, null, null, 'abcdef123')).toBe('Backup de MongoDB')
})

test('a git delta counts only what changed since the snapshot', () => {
  const snap = snapshotOf([
    { path: 'a.js', added: 5, removed: 1, isUntracked: false, isBinary: false, renamedFrom: null },
    { path: 'old-new.js', added: 10, removed: 0, isUntracked: true, isBinary: false, renamedFrom: null },
  ])
  const now = [
    { path: 'a.js', added: 9, removed: 3, isUntracked: false, isBinary: false, renamedFrom: null },
    { path: 'old-new.js', added: 10, removed: 0, isUntracked: true, isBinary: false, renamedFrom: null },
    { path: 'b.js', added: 2, removed: 2, isUntracked: false, isBinary: false, renamedFrom: null },
    { path: 'c.js', added: 7, removed: 0, isUntracked: true, isBinary: false, renamedFrom: null },
  ]
  expect(gitDelta(snap, now)).toEqual({ modified: 2, added: 1, plus: 13, minus: 4 })
})

test('add, update and remove work by id, and ids are never reused', () => {
  let r: any = applyOps({}, [{ op: 'goal', goal: 'Ship it' }, { op: 'add', title: 'Build' }, { op: 'add', title: 'Test' }], 10)
  expect(r.lines).toEqual(['goal set', 'added T1', 'added T2'])
  r = applyOps(r.board, [{ op: 'remove', id: 'T2' }, { op: 'add', title: 'Test again', before: 'T1' }], 20)
  expect(r.board.tasks.map((t: any) => t.id + ' ' + t.title)).toEqual(['T3 Test again', 'T1 Build'])
  expect(formatBoard(r.board).split(String.fromCharCode(10))).toEqual(['Goal: Ship it', 'T3 ○ Test again', 'T1 ○ Build'])
})

test('status changes set the times and report which tasks started and finished', () => {
  let r: any = applyOps({}, [{ op: 'add', title: 'Build', status: 'in_progress', phase: 'coding' }], 100)
  expect(r.started.map((t: any) => t.id)).toEqual(['T1'])
  expect(r.board.tasks[0].startedAt).toBe(100)
  r = applyOps(r.board, [{ op: 'update', id: 't1', status: 'done', detail: 'It builds.' }], 500)
  expect(r.finished.map((t: any) => t.id)).toEqual(['T1'])
  expect(r.board.tasks[0]).toEqual({ id: 'T1', title: 'Build', status: 'done', phase: 'coding', detail: 'It builds.', ops: [], startedAt: 100, endedAt: 500 })
})

test('one bad operation changes nothing', () => {
  const before = applyOps({}, [{ op: 'add', title: 'Build' }], 1).board
  const r: any = applyOps(before, [{ op: 'update', id: 'T1', status: 'done' }, { op: 'update', id: 'T9', status: 'done' }], 2)
  expect(r.error).toBe('op 2 (update): no task T9')
  expect(before.tasks[0].status).toBe('pending')
})

test('adding a title that is already open answers its id, so a retry adds nothing', () => {
  const first: any = applyOps({}, [{ op: 'add', title: 'Build' }], 1)
  const again: any = applyOps(first.board, [{ op: 'add', title: 'Build' }], 2)
  expect(again.lines).toEqual(['T1 already exists'])
  expect(again.board.tasks).toHaveLength(1)
})

test('old boards without ids get them', () => {
  const b = normalizeBoard({ goal: 'g', tasks: [{ title: 'A', status: 'done' }, { title: 'B', status: 'pending' }] })
  expect(b.tasks.map((t: any) => t.id)).toEqual(['T1', 'T2'])
  expect(b.nextId).toBe(3)
})

const ORIGIN = { sessionId: 'sess-1', cwd: 'D:/businet/pulso-devspace/repos/api', name: 'Login work' }
const ids = () => {
  let n = 0
  return () => 'P' + String(++n).padStart(4, '0')
}

test('defer moves a board task to pending, with its origin and context', () => {
  const board = applyOps({}, [{ op: 'add', title: 'Fix the timeout', detail: 'Only on slow networks.' }, { op: 'add', title: 'Ship' }], 1).board
  const r: any = applyOps(board, [{ op: 'defer', id: 'T1', detail: 'Repro: throttle to 3G, then log in.' }], 50, { origin: ORIGIN, makeId: ids() })
  expect(r.lines).toEqual(['deferred T1 as P0001'])
  expect(r.board.tasks.map((t: any) => t.id)).toEqual(['T2'])
  expect(r.pendingAdd).toEqual([{ id: 'P0001', title: 'Fix the timeout', createdAt: 50, origin: ORIGIN, detail: 'Repro: throttle to 3G, then log in.' }])
})

test('deferring the same title again from the same session answers the existing id', () => {
  const pending = [{ id: 'P0009', title: 'Fix the timeout', createdAt: 1, origin: ORIGIN }]
  const r: any = applyOps({}, [{ op: 'defer', title: 'Fix the timeout' }], 2, { pending, origin: ORIGIN, makeId: ids() })
  expect(r.lines).toEqual(['P0009 already pending'])
  expect(r.pendingAdd).toEqual([])
})

test('take moves a pending item into the board, and resolve closes one', () => {
  const pending = [
    { id: 'P0001', title: 'Fix the timeout', detail: 'Slow networks.', createdAt: 1, origin: ORIGIN },
    { id: 'P0002', title: 'Old idea', createdAt: 2, origin: ORIGIN },
  ]
  const r: any = applyOps({}, [{ op: 'take', id: 'p0001' }, { op: 'resolve', id: 'P0002' }], 5, { pending, origin: ORIGIN, makeId: ids() })
  expect(r.lines).toEqual(['took P0001 as T1', 'resolved P0002'])
  expect(r.board.tasks[0]).toEqual({ id: 'T1', title: 'Fix the timeout', status: 'pending', ops: [], note: 'from pending P0001', detail: 'Slow networks.' })
  expect(r.pendingRemove).toEqual(['P0001', 'P0002'])
  expect(applyOps({}, [{ op: 'take', id: 'P0001' }, { op: 'take', id: 'P0001' }], 5, { pending }).error).toBe('op 2 (take): no pending item P0001; list with scope pending')
})

test('a session sees the pending items put off inside its scope only', () => {
  const at = (id: string, cwd: string, createdAt: number) => ({ id, title: id, createdAt, origin: { sessionId: 's', cwd, name: null } })
  const items = [
    at('P0001', 'D:/businet/pulso-devspace/repos/api', 1),
    at('P0002', 'D:/businet/pulso-devspace', 3),
    at('P0003', 'D:/businet/pulso-devspace/repos/web', 2),
    at('P0004', 'D:/personal', 4),
  ]
  expect(pendingInScope(items, ['d:/businet/pulso-devspace/repos/api']).map((i: any) => i.id)).toEqual(['P0001'])
  expect(pendingInScope(items, ['d:/businet/pulso-devspace']).map((i: any) => i.id)).toEqual(['P0002', 'P0003', 'P0001'])
  expect(applyOps({}, [{ op: 'list', scope: 'pending' }], 1, { pending: [] }).lines).toEqual(['Pending is empty here.'])
})
