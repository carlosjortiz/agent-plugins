// Run with: node --test   (from the board folder)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadTask, openStore } from '../lib/store.js'

const CLI = fileURLToPath(new URL('../board.mjs', import.meta.url))
const STAGES = { backlog: 'Backlog', todo: 'Todo', progress: 'In Progress', review: 'In Review', done: 'Done' }
const OPTIONS = Object.values(STAGES).map((name, i) => ({ id: 'opt' + i, name }))

// A workspace root with the sync map, and in it a devspace whose .space/config.json names its project
// and whose repos/app is a checkout of me/app. gh is a fake: a query answers with the issue in
// issue.json, a mutation is appended to mutations.jsonl. How the issues stand (`query {`) gets no answer.
function world({ sync = true, item = { id: 'I7', status: 'Backlog' } } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'board-mirror-'))
  const devspace = path.join(base, 'app-devspace')
  const w = { base, store: path.join(base, 'store'), project: path.join(devspace, 'repos', 'app') }
  fs.mkdirSync(path.join(base, '.space'), { recursive: true })
  fs.writeFileSync(path.join(base, '.space', 'config.json'), JSON.stringify({ kind: 'workspace', tasks: sync ? { sync: { field: 'Status', stages: STAGES } } : {} }))
  fs.mkdirSync(path.join(devspace, '.space'), { recursive: true })
  fs.writeFileSync(path.join(devspace, '.space', 'config.json'), JSON.stringify({ kind: 'devspace', owner: 'me', projectNumber: 3, projectScope: 'user' }))
  fs.mkdirSync(w.project, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: w.project })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/me/app.git'], { cwd: w.project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: w.project })
  const script = path.join(base, 'gh.mjs')
  fs.writeFileSync(script, `import fs from 'node:fs'
const args = process.argv.slice(2)
const query = (args.find((a) => a.startsWith('query=')) ?? '').slice(6)
if (args[0] !== 'api') process.stdout.write('[]')
else if (query.startsWith('query {')) process.stdout.write('{}')
else if (query.trimStart().startsWith('mutation')) {
  fs.appendFileSync(process.env.FAKE_MUTATIONS, JSON.stringify({ query, args }) + '\\n')
  process.stdout.write(JSON.stringify({ data: { add: { item: { id: 'NEW' } }, set: { clientMutationId: null } } }))
} else {
  fs.appendFileSync(process.env.FAKE_QUERIES, JSON.stringify(args) + '\\n')
  process.stdout.write(fs.readFileSync(process.env.FAKE_ISSUE, 'utf8'))
}
`)
  w.env = {
    ...process.env, AGENT_BOARD_HOME: w.store, AGENT_BOARD_NO_REFRESH: '1',
    AGENT_BOARD_GH: JSON.stringify([process.execPath, script]),
    FAKE_ISSUE: path.join(base, 'issue.json'), FAKE_MUTATIONS: path.join(base, 'mutations.jsonl'), FAKE_QUERIES: path.join(base, 'queries.jsonl'),
    CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CLAUDE_CODE_SESSION_ID: 's1', CLAUDECODE: '1',
  }
  w.github = (it) => fs.writeFileSync(w.env.FAKE_ISSUE, JSON.stringify({ data: {
    repository: { issue: { id: 'ISSUE7', projectItems: { nodes: it ? [{ id: it.id, project: { id: 'P1' }, fieldValueByName: it.status ? { name: it.status } : null }] : [] } } },
    user: { projectV2: { id: 'P1', field: { id: 'F1', options: OPTIONS } } },
  } }))
  w.github(item)
  w.board = (...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: w.project, env: w.env, encoding: 'utf8' })
  const lines = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
  w.mutations = () => lines(w.env.FAKE_MUTATIONS).map((m) => m.query)
  w.queries = () => lines(w.env.FAKE_QUERIES)
  w.task = (id) => loadTask(openStore(w.store), id)
  w.newTask = (stage = 'todo') => {
    const id = /as #(\d+)/.exec(w.board('defer', '--title', 'Search'))[1]
    w.board('ops', JSON.stringify([{ op: 'link', id, issue: '7' }, { op: 'stage', id, stage }]))
    return id
  }
  return w
}

test('a stage change of an issue\'s task sets its project item\'s status, once', () => {
  const w = world()
  const id = w.newTask('todo')
  w.board('refresh-tasks')
  const [set] = w.mutations()
  assert.match(set, /updateProjectV2ItemFieldValue\(input: \{projectId: "P1", itemId: "I7", fieldId: "F1", value: \{singleSelectOptionId: "opt1"\}\}\)/)
  assert.deepEqual(w.queries()[0].filter((a) => /^(owner|name|number|powner|pnumber|field)=/.test(a)).sort(),
    ['field=Status', 'name=app', 'number=7', 'owner=me', 'pnumber=3', 'powner=me'])
  assert.equal(w.task(id).mirrored, 'todo')
  w.board('refresh-tasks')
  assert.equal(w.mutations().length, 1, 'a mirrored stage is not sent again')
  w.board('stage', id, 'review')
  w.board('refresh-tasks')
  assert.match(w.mutations()[1], /singleSelectOptionId: "opt3"/)
})

test('an issue not in the project is added to it; a status already right is only recorded', () => {
  const w = world({ item: null })
  const id = w.newTask('progress')
  w.board('refresh-tasks')
  const [add, set] = w.mutations()
  assert.match(add, /addProjectV2ItemById\(input: \{projectId: "P1", contentId: "ISSUE7"\}\)/)
  assert.match(set, /itemId: "NEW", fieldId: "F1", value: \{singleSelectOptionId: "opt2"\}/)
  const same = world({ item: { id: 'I7', status: 'Todo' } })
  const other = same.newTask('todo')
  same.board('refresh-tasks')
  assert.deepEqual([same.mutations().length, same.task(other).mirrored], [0, 'todo'])
  assert.equal(w.task(id).mirrored, 'progress')
})

test('a task outside a synced place, or with no issue, is never sent', () => {
  const w = world({ sync: false })
  const id = w.newTask('todo')
  w.board('refresh-tasks')
  assert.deepEqual([w.queries().length, w.mutations().length, w.task(id).mirrored], [0, 0, 'todo'])
  const plain = world()
  plain.board('defer', '--title', 'Internal only')
  plain.board('refresh-tasks')
  assert.equal(plain.queries().length, 0)
})
