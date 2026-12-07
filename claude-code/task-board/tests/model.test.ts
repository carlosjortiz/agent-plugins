import { expect, test } from 'claude-code/testing'
import { gitDelta, locate, mergeTasks, parseTitles, pendingTasks, projectDirName, sessionName, snapshotOf } from '../hooks/model.js'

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

test('pending tasks come from closed sessions inside the scope, and dismissed ones are gone', () => {
  const rec = (sessionId: string, cwd: string, tasks: any[], updatedAt = 1) => ({ sessionId, cwd, updatedAt, goal: 'g', tasks })
  const records = [
    rec('closed', 'D:\\businet\\pulso-devspace\\repos\\api', [{ title: 'Left', status: 'pending' }, { title: 'Done', status: 'done' }, { title: 'Gone', status: 'pending' }]),
    rec('open', 'D:\\businet\\pulso-devspace', [{ title: 'Still running', status: 'in_progress' }]),
    rec('outside', 'D:\\personal', [{ title: 'Other workspace', status: 'pending' }]),
  ]
  const out = pendingTasks(records, ['d:\\businet\\pulso-devspace'], 'me', new Set(['open']), new Set(['closed|Gone']))
  expect(out).toHaveLength(1)
  expect(out[0].tasks.map((t: any) => t.title)).toEqual(['Left'])
})

test('a resent board keeps ops, times and git data by title', () => {
  const prev = mergeTasks([], [{ title: 'A', status: 'in_progress' }], 100)
  prev[0].ops = [{ label: 'x', ok: true, ms: 1 }]
  prev[0].git = { snaps: {} }
  const next = mergeTasks(prev, [{ title: 'A', status: 'done' }], 500)
  expect(next[0].startedAt).toBe(100)
  expect(next[0].endedAt).toBe(500)
  expect(next[0].ops).toHaveLength(1)
  expect(next[0].git).toEqual({ snaps: {} })
})
