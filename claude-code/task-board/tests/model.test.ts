import { expect, test } from 'claude-code/testing'
import { applyOps, formatBoard, gitDelta, locate, normalizeBoard, parseTitles, pendingTasks, projectDirName, sessionName, snapshotOf } from '../hooks/model.js'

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

test('pending tasks come from other sessions in the scope, open or closed, and dismissed ones are gone', () => {
  const rec = (sessionId: string, cwd: string, tasks: any[], updatedAt = 1) => ({ sessionId, cwd, updatedAt, goal: 'g', tasks })
  const records = [
    rec('closed01', 'D:/businet/pulso-devspace/repos/api', [{ id: 'T1', title: 'Left', status: 'pending' }, { id: 'T2', title: 'Done', status: 'done' }, { id: 'T3', title: 'Gone', status: 'pending' }]),
    rec('open0001', 'D:/businet/pulso-devspace', [{ id: 'T1', title: 'Still running', status: 'in_progress' }], 2),
    rec('outside1', 'D:/personal', [{ id: 'T1', title: 'Other workspace', status: 'pending' }]),
  ]
  const out = pendingTasks(records, ['d:/businet/pulso-devspace'], 'me', new Set(['closed01:T3']))
  expect(out.map((g: any) => g.tasks.map((t: any) => t.title))).toEqual([['Still running'], ['Left']])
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

test('take copies a pending task here and dismisses it there', () => {
  const pending = [{ ref: 'abcd1234:T2', task: { id: 'T2', title: 'Add the endpoint', status: 'pending', detail: 'POST /orders' }, sessionName: 'Old work', isOpen: false }]
  const list: any = applyOps({}, [{ op: 'list', scope: 'pending' }], 1, pending)
  expect(list.lines).toEqual(['abcd1234:T2 ○ Add the endpoint (Old work, closed)'])
  expect(list.changed).toBe(false)
  const r: any = applyOps({}, [{ op: 'take', id: 'abcd1234:T2' }], 1, pending)
  expect(r.lines).toEqual(['took abcd1234:T2 as T1'])
  expect(r.board.tasks[0]).toEqual({ id: 'T1', title: 'Add the endpoint', status: 'pending', ops: [], detail: 'POST /orders', note: 'from Old work' })
  expect(r.dismissed).toEqual(['abcd1234:T2'])
})
