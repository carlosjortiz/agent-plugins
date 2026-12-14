// Run with: node --test   (from the board folder)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { listTasks, loadTask, openStore } from '../lib/store.js'
import { decide } from '../lib/sync.js'

const CLI = fileURLToPath(new URL('../board.mjs', import.meta.url))
const STAGES = { backlog: 'Backlog', todo: 'Todo', progress: 'In Progress', review: 'In Review', done: 'Done' }
const OPTIONS = Object.values(STAGES).map((name, i) => ({ id: 'opt' + i, name }))

// A workspace root with the sync rule, and in it a checkout of me/app whose folder names its project.
// gh is a fake: a query answers with the project in project.json, a mutation is appended to mutations.jsonl.
function world({ sync = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'board-sync-'))
  const w = { base, store: path.join(base, 'store'), project: path.join(base, 'app'), items: [] }
  fs.mkdirSync(path.join(base, '.wade'), { recursive: true })
  fs.writeFileSync(path.join(base, '.wade', 'tasks.json'), JSON.stringify(sync ? { sync: { field: 'Status', stages: STAGES } } : {}))
  fs.mkdirSync(path.join(w.project, '.wade'), { recursive: true })
  fs.writeFileSync(path.join(w.project, '.wade', 'tasks.json'), JSON.stringify({ project: { owner: 'me', number: 3, scope: 'user' } }))
  execFileSync('git', ['init', '-q'], { cwd: w.project })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/me/app.git'], { cwd: w.project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: w.project })
  const script = path.join(base, 'gh.mjs')
  fs.writeFileSync(script, `import fs from 'node:fs'
const args = process.argv.slice(2)
const query = (args.find((a) => a.startsWith('query=')) ?? '').slice(6)
if (args[0] !== 'api') process.stdout.write('[]')
else if (query.trimStart().startsWith('mutation')) {
  fs.appendFileSync(process.env.FAKE_MUTATIONS, JSON.stringify(query) + '\\n')
  process.stdout.write('{"data":{}}')
} else process.stdout.write(fs.readFileSync(process.env.FAKE_PROJECT, 'utf8'))
`)
  w.env = {
    ...process.env, AGENT_BOARD_HOME: w.store, AGENT_BOARD_ROOTS: JSON.stringify([base]), AGENT_BOARD_NO_REFRESH: '1',
    AGENT_BOARD_GH: JSON.stringify([process.execPath, script]),
    FAKE_PROJECT: path.join(base, 'project.json'), FAKE_MUTATIONS: path.join(base, 'mutations.jsonl'),
    CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CLAUDE_CODE_SESSION_ID: 's1', CLAUDECODE: '1',
  }
  w.github = (items) => fs.writeFileSync(w.env.FAKE_PROJECT, JSON.stringify({ data: { user: { projectV2: {
    id: 'P1', field: { id: 'F1', options: OPTIONS },
    items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: items.map((it) => ({
      id: 'I' + it.number,
      fieldValueByName: it.status ? { name: it.status, updatedAt: new Date(it.at ?? 0).toISOString() } : null,
      content: { __typename: 'Issue', number: it.number, title: it.title ?? 'Issue ' + it.number, state: it.state ?? 'OPEN',
        url: 'https://github.com/me/app/issues/' + it.number, repository: { nameWithOwner: it.repo ?? 'me/app' } },
    })) },
  } } } }))
  w.board = (...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: w.project, env: w.env, encoding: 'utf8' })
  w.mutations = () => fs.existsSync(w.env.FAKE_MUTATIONS) ? fs.readFileSync(w.env.FAKE_MUTATIONS, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
  w.tasks = () => listTasks(openStore(w.store))
  return w
}

test('decide: the side that changed since the last sync wins, the later one when both did', () => {
  const task = (stage, stageAt, syncStatus) => ({ stage, stageAt, syncStatus })
  assert.deepEqual(decide(task('todo', 5, 'Todo'), { status: 'Todo', at: 1 }, STAGES), null)
  assert.deepEqual(decide(task('todo', 5, 'Todo'), { status: 'In Progress', at: 9 }, STAGES), { stage: 'progress', seen: 'In Progress' })
  assert.deepEqual(decide(task('review', 5, 'Todo'), { status: 'Todo', at: 1 }, STAGES), { push: 'In Review', seen: 'In Review' })
  assert.deepEqual(decide(task('review', 5, 'Todo'), { status: 'Done', at: 9 }, STAGES), { stage: 'done', seen: 'Done' })
  assert.deepEqual(decide(task('review', 9, 'Todo'), { status: 'Done', at: 5 }, STAGES), { push: 'In Review', seen: 'In Review' })
  assert.deepEqual(decide(task('todo', 5, undefined), { status: 'Todo', at: 1 }, STAGES), { seen: 'Todo' })
  assert.deepEqual(decide(task('todo', 5, undefined), { status: null, at: 0 }, STAGES), { push: 'Todo', seen: 'Todo' })
  assert.deepEqual(decide(task('todo', 5, 'Todo'), { status: 'Blocked', at: 9 }, STAGES), null)
})

test('the open issues of a synced project come in as tasks in their column; done or closed ones do not', () => {
  const w = world()
  w.github([{ number: 7, status: 'Todo', title: 'Search' }, { number: 8 }, { number: 9, status: 'Done' }, { number: 10, status: 'Todo', state: 'CLOSED' }, { number: 11, status: 'Todo', repo: 'me/other' }])
  w.board('refresh-tasks')
  const byIssue = Object.fromEntries(w.tasks().map((it) => [it.issue.number, it]))
  assert.deepEqual(Object.keys(byIssue).map(Number).sort((a, b) => a - b), [7, 8, 11])
  assert.deepEqual([byIssue[7].title, byIssue[7].stage, byIssue[7].syncStatus, byIssue[7].web], ['Search', 'todo', 'Todo', 'https://github.com/me/app'])
  assert.equal(byIssue[7].repo, w.project)
  assert.equal(byIssue[8].stage, 'backlog')
  assert.equal(byIssue[11].repo, undefined)
  w.board('refresh-tasks')
  assert.equal(w.tasks().length, 3, 'a second sync imports nothing again')
})

test('a status changed on GitHub moves the task, and a stage changed on the board moves the item', () => {
  const w = world()
  w.github([{ number: 7, status: 'Todo', at: 1 }])
  w.board('refresh-tasks')
  const id = w.tasks()[0].id
  w.github([{ number: 7, status: 'In Progress', at: Date.now() + 1000 }])
  w.board('refresh-tasks')
  assert.equal(loadTask(openStore(w.store), id).stage, 'progress')
  assert.equal(w.mutations().length, 0)
  w.board('stage', id, 'review')
  w.board('refresh-tasks')
  const [mutation] = w.mutations()
  assert.match(mutation, /itemId: "I7", fieldId: "F1", value: \{singleSelectOptionId: "opt3"\}/)
  assert.equal(loadTask(openStore(w.store), id).syncStatus, 'In Review')
})

test('a task held for its start command takes In Progress from GitHub, and a place without the sync rule is left alone', () => {
  const w = world()
  w.github([{ number: 7, status: 'Todo', at: 1 }])
  w.board('refresh-tasks')
  const id = w.tasks()[0].id
  w.board('ops', JSON.stringify([{ op: 'stage', id, stage: 'todo', startOn: '/aa:mode' }]))
  w.github([{ number: 7, status: 'In Progress', at: Date.now() + 1000 }])
  w.board('refresh-tasks')
  const item = loadTask(openStore(w.store), id)
  assert.deepEqual([item.stage, item.startOn], ['progress', undefined])
  const off = world({ sync: false })
  off.github([{ number: 7, status: 'Todo' }])
  off.board('refresh-tasks')
  assert.equal(off.tasks().length, 0)
})
