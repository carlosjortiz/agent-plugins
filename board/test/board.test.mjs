// Run with: node --test   (from the board folder)
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { listTasks, loadBoard, loadSession, loadTask, openStore, saveTask, taskHistory, writing } from '../lib/store.js'

const CLI = fileURLToPath(new URL('../board.mjs', import.meta.url))

// A fresh world per test: a board store, a Claude config folder, and a project folder that is a git repo.
function world() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'board-test-'))
  const w = { base, store: path.join(base, 'store'), claude: path.join(base, 'claude'), project: path.join(base, 'project'),
    codex: path.join(base, 'codex'), copilot: path.join(base, 'copilot'), pi: path.join(base, 'pi') }
  fs.mkdirSync(w.project, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: w.project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: w.project })
  return w
}

function board(w, args, { session = 's1', input, terminal = 't1' } = {}) {
  const env = { ...process.env, AGENT_BOARD_HOME: w.store, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, COPILOT_HOME: w.copilot, PI_CODING_AGENT_DIR: w.pi, HC_TERMINAL_ID: terminal, CLAUDE_CODE_SESSION_ID: session, CLAUDECODE: '1', AGENT_BOARD_NO_REFRESH: '1' }
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { cwd: w.project, env, input, encoding: 'utf8' }) }
  } catch (error) {
    return { code: error.status, out: String(error.stdout) + String(error.stderr) }
  }
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
// What the store holds: a session's board, a task.
const boardOf = (w, session = 's1') => loadBoard(openStore(w.store), session)
const itemOf = (w, id) => loadTask(openStore(w.store), id)
const stepOf = (out) => /(?:added|took \S+ as) #(\d+)/.exec(out)[1]
const running = (w, pid, sessionId, cwd) => {
  fs.mkdirSync(path.join(w.claude, 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(w.claude, 'sessions', pid + '.json'), JSON.stringify({ pid, sessionId, cwd, status: 'busy' }))
}
const transcript = (w, cwd, id, lines) => {
  const dir = path.join(w.claude, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

test('the CLI keeps a board with numbered ids that are never reused', () => {
  const w = world()
  assert.match(board(w, ['goal', 'Ship', 'it']).out, /new group #1\n/)
  assert.match(board(w, ['add', 'Build', '--status', 'in_progress', '--phase', 'coding']).out, /added #2\n/)
  board(w, ['add', 'Test'])
  board(w, ['remove', '3'])
  const out = board(w, ['add', 'Test again']).out
  assert.match(out, /added #4\n/)
  assert.match(out, /#1 Goal: Ship it\n#2 ◉ Build \[coding\]\n#4 ○ Test again/)
  const record = boardOf(w)
  assert.equal(record.terminal, 't1')
  assert.equal(record.agent, 'claude-code')
})

test('a bad command changes nothing and exits with 1', () => {
  const w = world()
  board(w, ['add', 'Build'])
  const before = JSON.stringify(boardOf(w))
  const r = board(w, ['ops', JSON.stringify([{ op: 'add', title: 'Other' }, { op: 'update', id: '7', status: 'done' }])])
  assert.equal(r.code, 1)
  assert.match(r.out, /Nothing changed\. op 2 \(update\): no step #7\./)
  assert.equal(JSON.stringify(boardOf(w)), before)
  assert.match(board(w, ['add', 'Other']).out, /added #3\n/, 'the refused add took no id')
})

test('defer moves a task to the pending store, and another session takes it', () => {
  const w = world()
  const step = stepOf(board(w, ['add', 'Fix the timeout', '--detail', 'Slow networks.']).out)
  const id = new RegExp('deferred #' + step + ' as #(\\d+)').exec(board(w, ['defer', step, '--detail', 'Throttle to 3G.']).out)[1]
  const item = itemOf(w, id)
  assert.equal(item.detail, 'Throttle to 3G.')
  assert.equal(item.origin.sessionId, 's1')
  assert.match(board(w, ['pending'], { session: 's2' }).out, new RegExp('#' + id + ' Fix the timeout'))
  assert.match(board(w, ['take', id], { session: 's2' }).out, new RegExp('took #' + id + ' as #5\\n'))
  const taken = itemOf(w, id)
  assert.equal(taken.stage, 'todo')
  assert.equal(taken.session.id, 's2')
  assert.equal(taken.baseSha.length, 40)
  assert.doesNotMatch(board(w, ['pending'], { session: 's2' }).out, new RegExp('#' + id + ' '))
})

const deferNew = (w, title) => /as #(\d+)/.exec(board(w, ['defer', '--title', title]).out)[1]
const gate = (w, session, event) => board(w, ['gate'], { input: JSON.stringify({ session_id: session, cwd: w.project, ...event }) })

test('a taken task waits in todo through its session\'s requests, and is in progress once a step starts', () => {
  const w = world()
  const a = deferNew(w, 'First')
  const step = stepOf(board(w, ['take', a], { session: 's2' }).out)
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit' })
  assert.equal(itemOf(w, a).stage, 'todo')
  board(w, ['start', step], { session: 's2' })
  assert.equal(itemOf(w, a).stage, 'progress')
})

test('a taken task is in progress once its session edits or runs a command, with no step at all', () => {
  const w = world()
  const a = deferNew(w, 'First')
  board(w, ['take', a], { session: 's2' })
  const call = (tool_name, tool_input = {}) => board(w, ['hook'], { input: JSON.stringify({ session_id: 's2', cwd: w.project, hook_event_name: 'PreToolUse', tool_name, tool_input }) })
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit' })
  call('Read')
  call('Bash', { command: 'board pending' })
  assert.equal(itemOf(w, a).stage, 'todo', 'reading and the board itself are not work on it')
  assert.equal(gate(w, 's2', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: {} }).out, '', 'no call is refused')
  call('Edit', { file_path: 'x.txt' })
  assert.equal(itemOf(w, a).stage, 'progress')
})

test('a task that starts on a command stays in todo through its steps until a prompt opens with that command', () => {
  const w = world()
  const a = deferNew(w, 'First')
  board(w, ['ops', JSON.stringify([{ op: 'stage', id: a, stage: 'todo', startOn: '/aa:mode' }])])
  const step = stepOf(board(w, ['take', a], { session: 's2' }).out)
  board(w, ['start', step], { session: 's2' })
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit', prompt: '/aa:model nope' })
  assert.equal(itemOf(w, a).stage, 'todo')
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit', prompt: '  /aa:mode let us build it' })
  assert.equal(itemOf(w, a).stage, 'progress')
  assert.equal(itemOf(w, a).startOn, undefined)
})

test('a task that a skill starts stays in todo through prompts until the skill moves it to progress', () => {
  const w = world()
  const a = deferNew(w, 'First')
  board(w, ['ops', JSON.stringify([{ op: 'stage', id: a, stage: 'todo', startOn: 'issue-analyze' }])])
  const step = stepOf(board(w, ['take', a], { session: 's2' }).out)
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit', prompt: '/issue-analyze 12' })
  board(w, ['start', step], { session: 's2' })
  assert.equal(itemOf(w, a).stage, 'todo')
  board(w, ['stage', a, 'progress'], { session: 's2' })
  assert.equal(itemOf(w, a).stage, 'progress')
})

test('only a task in progress pauses, with a reason; resume clears it', () => {
  const w = world()
  const id = deferNew(w, 'Pausable')
  assert.match(board(w, ['pause', id, '--reason', 'waiting']).out, /only a task in progress pauses/)
  board(w, ['stage', id, 'progress'])
  assert.match(board(w, ['pause', id]).out, /pause needs a reason/)
  board(w, ['pause', id, '--reason', 'Waiting for #17'])
  assert.deepEqual(itemOf(w, id).pause.reason, 'Waiting for #17')
  assert.match(board(w, ['tasks']).out, new RegExp('#' + id + ' \\[progress\\] Pausable \\(paused: Waiting for #17\\)'))
  board(w, ['resume', id])
  assert.equal(itemOf(w, id).pause, undefined)
  board(w, ['pause', id, '--reason', 'again'])
  board(w, ['stage', id, 'review'])
  assert.equal(itemOf(w, id).pause, undefined)
})

test('stage and link set a task by hand, and resolve marks it done', () => {
  const w = world()
  const id = deferNew(w, 'By hand')
  assert.match(board(w, ['stage', id, 'shipped']).out, /stage must be one of/)
  board(w, ['link', id, '--issue', '#12', '--pr', '57'])
  assert.deepEqual([itemOf(w, id).issue, itemOf(w, id).pr], [{ number: 12 }, { number: 57 }])
  board(w, ['resolve', id])
  const done = itemOf(w, id)
  assert.equal(done.stage, 'done')
  assert.ok(done.doneAt > 0)
})

test('task --from-session makes the current goal a task in progress of this session', () => {
  const w = world()
  assert.match(board(w, ['task', '--from-session']).out, /task needs a title/)
  board(w, ['goal', 'Rework the anchor'])
  const id = /task #(\d+) in progress/.exec(board(w, ['task', '--from-session']).out)[1]
  const item = itemOf(w, id)
  assert.deepEqual([item.title, item.stage, item.session.id], ['Rework the anchor', 'progress', 's1'])
  board(w, ['add', 'Draw the cards', '--status', 'done'])
  const tasks = JSON.parse(board(w, ['agents', '--cwd', w.project]).out).tasks
  assert.deepEqual(tasks.find((x) => x.id === id).steps, { done: 1, total: 1 }, 'the request it came from works for it')
})

test('a task counts the steps of every request that works for it, and only those', () => {
  const w = world()
  const id = deferNew(w, 'Ship search')
  const other = deferNew(w, 'Other work')
  const taken = stepOf(board(w, ['take', id], { session: 's2' }).out)
  board(w, ['done', taken], { session: 's2' })
  // A later request of the session that took it works for it too.
  board(w, ['goal', 'Work on it'], { session: 's2' })
  board(w, ['add', 'Write it', '--status', 'done'], { session: 's2' })
  board(w, ['add', 'Test it'], { session: 's2' })
  // Another session's work, with no task of its own, counts for none.
  board(w, ['goal', 'Unrelated'], { session: 's3' })
  board(w, ['add', 'Something else', '--status', 'done'], { session: 's3' })
  const steps = () => Object.fromEntries(JSON.parse(board(w, ['agents', '--cwd', w.project]).out).tasks.map((x) => [x.id, x.steps]))
  assert.deepEqual(steps(), { [id]: { done: 2, total: 3 }, [other]: { done: 0, total: 0 } })
  // Once the task is done, a new request works for nothing.
  board(w, ['resolve', id], { session: 's2' })
  board(w, ['goal', 'Next thing'], { session: 's2' })
  board(w, ['add', 'Unrelated step'], { session: 's2' })
  assert.deepEqual(steps()[id], { done: 2, total: 3 })
})

// A fake gh that answers with the JSON in the file FAKE_GH names, whatever it is asked.
function fakeGh(w, answer) {
  const script = path.join(w.base, 'gh.mjs')
  const file = path.join(w.base, 'gh.json')
  fs.writeFileSync(script, "import fs from 'node:fs'\nprocess.stdout.write(fs.readFileSync(process.env.FAKE_GH, 'utf8'))\n")
  fs.writeFileSync(file, JSON.stringify(answer))
  process.env.AGENT_BOARD_GH = JSON.stringify([process.execPath, script])
  process.env.FAKE_GH = file
  return (next) => fs.writeFileSync(file, JSON.stringify(next))
}

test('an open pull request puts a task in review, and its merge in done', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  execFileSync('git', ['checkout', '-q', '-b', 'feat/session-search'], { cwd: w.project })
  const id = deferNew(w, 'Search ranking')
  board(w, ['take', id])
  const answer = fakeGh(w, [{ number: 57, state: 'OPEN', url: 'https://x/pull/57', closingIssuesReferences: [{ number: 15 }] }])
  board(w, ['refresh-tasks'])
  let item = itemOf(w, id)
  assert.deepEqual([item.stage, item.pr.number, item.issue], ['review', 57, { number: 15 }])
  answer([{ number: 57, state: 'MERGED', url: 'https://x/pull/57', closingIssuesReferences: [] }])
  board(w, ['refresh-tasks'])
  item = itemOf(w, id)
  assert.equal(item.stage, 'done')
  assert.ok(item.doneAt > 0)
})

// A command for config.json's onMerged: it adds its arguments to calls.json and exits with the code in code.txt.
function mergedHook(w) {
  const script = path.join(w.base, 'merged.mjs')
  const calls = path.join(w.base, 'calls.json')
  const code = path.join(w.base, 'code.txt')
  fs.writeFileSync(script, [
    "import fs from 'node:fs'",
    'const [calls, code, ...args] = process.argv.slice(2)',
    "const all = fs.existsSync(calls) ? JSON.parse(fs.readFileSync(calls, 'utf8')) : []",
    'fs.writeFileSync(calls, JSON.stringify([...all, args]))',
    "process.exit(Number(fs.readFileSync(code, 'utf8')))",
  ].join('\n'))
  fs.mkdirSync(w.store, { recursive: true })
  fs.writeFileSync(path.join(w.store, 'config.json'), JSON.stringify({ onMerged: [process.execPath, script, calls, code] }))
  const exits = (n) => fs.writeFileSync(code, String(n))
  exits(0)
  return { exits, calls: () => (fs.existsSync(calls) ? read(calls) : []) }
}

test('a merged pull request of a worktree task runs onMerged until it succeeds', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  const hook = mergedHook(w)
  const answer = fakeGh(w, [{ number: 61, state: 'OPEN', url: 'https://x/pull/61', closingIssuesReferences: [] }])
  const tree = path.join(w.base, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat/close-me', tree], { cwd: w.project })
  const id = deferNew(w, 'Close me')
  board(w, ['take', id, '--cwd', tree], { session: 's9' })
  board(w, ['refresh-tasks'])
  assert.deepEqual(hook.calls(), []) // in review: nothing merged yet
  answer([{ number: 61, state: 'MERGED', url: 'https://x/pull/61', closingIssuesReferences: [] }])
  hook.exits(1)
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'done')
  assert.deepEqual(hook.calls(), [[itemOf(w, id).session.cwd, '--task', id, '--branch', 'feat/close-me', '--pr', '61']])
  hook.exits(0)
  board(w, ['refresh-tasks'])
  assert.equal(hook.calls().length, 2) // it failed, so it ran again
  board(w, ['refresh-tasks'])
  assert.equal(hook.calls().length, 2) // it succeeded: never again
})

test('onMerged stays out of a task of the main checkout and of a merge without a pull request', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  const hook = mergedHook(w)
  const answer = fakeGh(w, [])
  const tree = path.join(w.base, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat/no-pr', tree], { cwd: w.project })
  const local = deferNew(w, 'Direct merge')
  board(w, ['take', local, '--cwd', tree], { session: 's9' })
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'work')
  git(w.project, 'merge', '-q', '--ff-only', 'feat/no-pr')
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, local).stage, 'done')
  execFileSync('git', ['checkout', '-q', '-b', 'feat/in-main'], { cwd: w.project })
  const main = deferNew(w, 'In the main checkout')
  board(w, ['take', main])
  answer([{ number: 62, state: 'MERGED', url: 'https://x/pull/62', closingIssuesReferences: [] }])
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, main).stage, 'done')
  assert.deepEqual(hook.calls(), [])
})

test('a worktree branch merged into its base without a pull request puts its task in done', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  fakeGh(w, [])
  const tree = path.join(w.base, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat/no-pr', tree], { cwd: w.project })
  const id = deferNew(w, 'Direct merge')
  board(w, ['take', id, '--cwd', tree], { session: 's9' })
  const taken = itemOf(w, id)
  assert.deepEqual([taken.branch, taken.base !== null, taken.stage], ['feat/no-pr', true, 'todo'])
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'todo') // nothing new on the branch yet
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'work')
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'todo') // committed, not merged
  git(w.project, 'merge', '-q', '--ff-only', 'feat/no-pr')
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'done')
})

test('a pull request opened after the branch was merged into its base links to the task and puts it back in review', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  const answer = fakeGh(w, [])
  const tree = path.join(w.base, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat/merged-first', tree], { cwd: w.project })
  const id = deferNew(w, 'Merged into its base for testing')
  board(w, ['take', id, '--cwd', tree], { session: 's9' })
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'work')
  git(w.project, 'merge', '-q', '--ff-only', 'feat/merged-first')
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'done')
  answer([{ number: 434, state: 'OPEN', url: 'https://x/pull/434', closingIssuesReferences: [{ number: 425 }] }])
  board(w, ['refresh-tasks'])
  const item = itemOf(w, id)
  assert.deepEqual([item.stage, item.pr?.number, item.issue], ['review', 434, { number: 425 }])
})

test('a task with an open pull request stays in review when gh can\'t answer and its branch is merged into its base', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  const answer = fakeGh(w, [{ number: 257, state: 'OPEN', url: 'https://x/pull/257', closingIssuesReferences: [] }])
  const tree = path.join(w.base, 'tree')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'fix/tested-in-base', tree], { cwd: w.project })
  const id = deferNew(w, 'Merged into its base while its pull request is open')
  board(w, ['take', id, '--cwd', tree], { session: 's9' })
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
  git(tree, 'commit', '-q', '--allow-empty', '-m', 'work')
  board(w, ['refresh-tasks'])
  assert.equal(itemOf(w, id).stage, 'review')
  git(w.project, 'merge', '-q', '--ff-only', 'fix/tested-in-base')
  answer(null)
  board(w, ['refresh-tasks'])
  assert.deepEqual([itemOf(w, id).stage, itemOf(w, id).pr?.number], ['review', 257])
})

test('each stage change of a task adds one row to its history, with who made it', (t) => {
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  const w = world()
  execFileSync('git', ['checkout', '-q', '-b', 'feat/history'], { cwd: w.project })
  const id = deferNew(w, 'Tracked')
  const step = stepOf(board(w, ['take', id], { session: 's2' }).out)
  board(w, ['start', step], { session: 's2' })
  board(w, ['take', id], { session: 's2' })
  const answer = fakeGh(w, [{ number: 8, state: 'OPEN', url: 'https://x/pull/8', closingIssuesReferences: [] }])
  board(w, ['refresh-tasks'])
  board(w, ['refresh-tasks'])
  answer([{ number: 8, state: 'MERGED', url: 'https://x/pull/8', closingIssuesReferences: [] }])
  board(w, ['refresh-tasks'])
  const history = taskHistory(openStore(w.store), id)
  assert.deepEqual(history.map((e) => [e.from, e.to, e.by]), [
    [null, 'backlog', 'cli'], ['backlog', 'todo', 'cli'], ['todo', 'progress', 'cli'], ['progress', 'review', 'refresh'], ['review', 'done', 'refresh'],
  ], 'a refused take and a refresh that finds nothing new add no row')
  assert.ok(history.every((e, i) => e.at >= (history[i - 1]?.at ?? 0)))
  assert.equal(history.at(-1).at, itemOf(w, id).doneAt)
})

test('agents gives the GitHub pages of a task\'s issue and pull request', () => {
  const w = world()
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:owner/repo.git'], { cwd: w.project })
  const linked = deferNew(w, 'Linked by hand')
  board(w, ['link', linked, '--issue', '12', '--pr', '57'])
  execFileSync('git', ['checkout', '-q', '-b', 'feat/42-x'], { cwd: w.project })
  const taken = deferNew(w, 'Taken on a branch')
  board(w, ['take', taken])
  const tasks = Object.fromEntries(JSON.parse(board(w, ['agents', '--cwd', w.project]).out).tasks.map((x) => [x.id, x]))
  assert.deepEqual([tasks[linked].issue.url, tasks[linked].pr.url], ['https://github.com/owner/repo/issues/12', 'https://github.com/owner/repo/pull/57'])
  assert.equal(tasks[taken].issue.url, 'https://github.com/owner/repo/issues/42')
})

test('a task taken on an issue-start branch links that issue', () => {
  const w = world()
  execFileSync('git', ['checkout', '-q', '-b', 'feat/42-stage-icons'], { cwd: w.project })
  const id = deferNew(w, 'Icons')
  board(w, ['take', id])
  const item = itemOf(w, id)
  assert.deepEqual([item.branch, item.issue], ['feat/42-stage-icons', { number: 42 }])
})

test('a branch names an issue only after a type prefix: feat/42-x, story/7', async () => {
  const { issueFromBranch } = await import('../lib/model.js')
  const cases = { 'feat/42-x': 42, 'fix/3-y': 3, 'refactor/9-z': 9, 'chore/5-w': 5, 'story/7': 7, 'story/7-x': 7, 'release/2024-12': null, 'main': null, 'feat/no-number': null }
  for (const [branch, issue] of Object.entries(cases)) assert.equal(issueFromBranch(branch), issue, branch)
})

const tasksOf = (w) => listTasks(openStore(w.store))
const prompt = (w, session = 's1') => gate(w, session, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })

test('a session on an issue branch with no task makes one in todo, linked, with no step', () => {
  const w = world()
  execFileSync('git', ['checkout', '-q', '-b', 'feat/42-stage-icons'], { cwd: w.project })
  prompt(w)
  const [item] = tasksOf(w)
  assert.deepEqual([item.stage, item.session.id, item.issue, item.branch, item.title], ['todo', 's1', { number: 42 }, 'feat/42-stage-icons', '#42 stage icons'])
  assert.deepEqual(boardOf(w).tasks, [], 'no step to remove by hand')
  board(w, ['goal', 'Draw the icons'])
  assert.equal(boardOf(w).groups.at(-1).taskId, item.id, 'the plan works for the task')
  prompt(w)
  assert.equal(itemOf(w, item.id).stage, 'todo', 'a request alone is not work on it')
  board(w, ['add', 'Draw them', '--status', 'in_progress'])
  assert.equal(itemOf(w, item.id).stage, 'progress', 'its first step started')
})

test('a session on an issue branch takes the task put off for that issue instead of making another', () => {
  const w = world()
  const id = deferNew(w, 'Stage icons')
  board(w, ['link', id, '--issue', '42'])
  execFileSync('git', ['checkout', '-q', '-b', 'feat/42-stage-icons'], { cwd: w.project })
  prompt(w, 's2')
  assert.equal(tasksOf(w).length, 1)
  const item = itemOf(w, id)
  assert.deepEqual([item.stage, item.session.id, item.branch], ['todo', 's2', 'feat/42-stage-icons'])
  assert.deepEqual(boardOf(w, 's2').tasks, [], 'no step to remove by hand')
})

test('a second session on the branch of a task under way, or one that closed its task, gets no new task', () => {
  const w = world()
  execFileSync('git', ['checkout', '-q', '-b', 'story/7'], { cwd: w.project })
  prompt(w, 's1')
  const [item] = tasksOf(w)
  assert.deepEqual([item.issue, item.stage], [{ number: 7 }, 'todo'])
  prompt(w, 's2')
  assert.equal(tasksOf(w).length, 1, 'the verifying session does not duplicate it')
  board(w, ['stage', item.id, 'done'])
  prompt(w, 's1')
  assert.deepEqual(tasksOf(w).map((it) => it.stage), ['done'], 'a task closed on purpose stays closed')
})

test('a session in a code repository makes no second task for one placed there and worked on from its devspace', () => {
  const w = world()
  const code = path.join(w.project, 'repos', 'app')
  fs.mkdirSync(code, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'story/7'], { cwd: code })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: code })
  const id = deferNew(w, 'The story')
  board(w, ['link', id, '--issue', '7'])
  board(w, ['take', id])
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit', prompt: 'go', cwd: code })
  assert.equal(tasksOf(w).length, 2, 'issue 7 of the devspace is not issue 7 of the code repository')
  board(w, ['place', id, code])
  gate(w, 's3', { hook_event_name: 'UserPromptSubmit', prompt: 'go', cwd: code })
  const other = tasksOf(w).find((it) => String(it.id) !== String(id))
  board(w, ['delete', other.id, '--any'])
  gate(w, 's3', { hook_event_name: 'UserPromptSubmit', prompt: 'go', cwd: code })
  assert.deepEqual(tasksOf(w).map((it) => String(it.id)), [String(id)])
  assert.equal(itemOf(w, id).session.id, 's1', 'it stays with the session of the devspace')
})

// What herdr's Create task button leaves: a task with no session, linked to its branch, in todo.
const planned = (w, title, link) => {
  const id = /as #(\d+)/.exec(board(w, ['defer', '--title', title], { session: 'herdr' }).out)[1]
  board(w, ['ops', JSON.stringify([{ op: 'link', id, ...link }, { op: 'stage', id, stage: 'todo' }])], { session: 'herdr' })
  return id
}

test('a session on the branch of a task planned with no issue takes it', () => {
  const w = world()
  const id = planned(w, 'Refactor tabs', { branch: 'feat/refactor-tabs' })
  execFileSync('git', ['checkout', '-q', '-b', 'feat/refactor-tabs'], { cwd: w.project })
  prompt(w, 's2')
  assert.equal(tasksOf(w).length, 1)
  const item = itemOf(w, id)
  assert.deepEqual([item.stage, item.session.id, item.branch, item.issue], ['todo', 's2', 'feat/refactor-tabs', undefined])
  assert.deepEqual(boardOf(w, 's2').tasks, [], 'no step to remove by hand')
})

test('a session on an issue branch takes the task planned for it in todo, once', () => {
  const w = world()
  const id = planned(w, 'Stage icons', { issue: '42', branch: 'feat/42-stage-icons' })
  execFileSync('git', ['checkout', '-q', '-b', 'feat/42-stage-icons'], { cwd: w.project })
  prompt(w, 's2')
  prompt(w, 's3')
  assert.equal(tasksOf(w).length, 1)
  assert.deepEqual([itemOf(w, id).session.id, itemOf(w, id).issue], ['s2', { number: 42 }])
})

test('link refuses an empty branch', () => {
  const w = world()
  const id = deferNew(w, 'X')
  const r = board(w, ['link', id, '--branch', ' '])
  assert.equal(r.code, 1)
  assert.match(r.out, /branch must be a branch name/)
})

test('a session on a branch that names no issue gets no task', () => {
  const w = world()
  for (const branch of ['release/2024-12', 'feat/no-number']) {
    execFileSync('git', ['checkout', '-q', '-b', branch], { cwd: w.project })
    prompt(w)
  }
  assert.deepEqual(tasksOf(w), [])
})

test('a finished task records the git changes made while it ran', () => {
  const w = world()
  fs.writeFileSync(path.join(w.project, 'old.txt'), 'a\n')
  execFileSync('git', ['add', '.'], { cwd: w.project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'old'], { cwd: w.project })
  const step = stepOf(board(w, ['add', 'Code it', '--status', 'in_progress']).out)
  fs.writeFileSync(path.join(w.project, 'old.txt'), 'a\nb\nc\n')
  fs.writeFileSync(path.join(w.project, 'new.txt'), '1\n2\n3\n4\n')
  board(w, ['done', step])
  const task = boardOf(w).tasks[0]
  assert.deepEqual(task.git.stats, { modified: 1, added: 1, plus: 6, minus: 0 })
})

test('the PreToolUse hook records the activity and the tool calls of the active task', () => {
  const w = world()
  board(w, ['add', 'Code it', '--status', 'in_progress'])
  const event = { session_id: 's1', hook_event_name: 'PreToolUse', cwd: w.project, tool_name: 'Edit', tool_input: { file_path: path.join(w.project, 'x.js') } }
  board(w, ['hook'], { input: JSON.stringify(event) })
  let record = boardOf(w)
  assert.equal(record.activity.text, 'editing x.js')
  assert.deepEqual(record.tasks[0].ops.map((o) => o.label), ['editing x.js'])
  board(w, ['hook'], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'Stop', cwd: w.project }) })
  record = boardOf(w)
  assert.equal(record.activity ?? null, null)
  // A subagent's tool calls never touch the board.
  board(w, ['hook'], { input: JSON.stringify({ ...event, agent_id: 'sub', tool_input: { file_path: 'y.js' } }) })
  assert.equal(boardOf(w).activity ?? null, null)
})

test('the view finds this session by the focused terminal, with pending items and the sessions of the folder', () => {
  const w = world()
  board(w, ['goal', 'Live work'], { session: 'live', terminal: 't9' })
  board(w, ['add', 'Doing it', '--status', 'in_progress'], { session: 'live', terminal: 't9' })
  const later = stepOf(board(w, ['add', 'Later'], { session: 'old', terminal: 't2' }).out)
  board(w, ['defer', later], { session: 'old', terminal: 't2' })
  running(w, 100, 'live', w.project)
  transcript(w, w.project, 'live', [{ type: 'mode', timestamp: '2026-03-01T00:00:00Z', entrypoint: 'cli' }, { type: 'user' }, { type: 'ai-title', aiTitle: 'Live work title' }])
  transcript(w, w.project, 'old', [{ type: 'mode', timestamp: '2026-01-01T00:00:00Z', entrypoint: 'cli' }, { type: 'user' }, { type: 'custom-title', customTitle: 'Old work' }])
  transcript(w, w.project, 'probe', [{ type: 'mode', timestamp: '2026-04-01T00:00:00Z', entrypoint: 'sdk-cli' }, { type: 'user' }])
  transcript(w, w.project, 'empty', [{ type: 'mode' }])

  const v = JSON.parse(board(w, ['view', '--cwd', w.project, '--terminal', 't9']).out)
  assert.equal(v.current.sessionId, 'live')
  assert.equal(v.current.name, 'Live work title')
  assert.deepEqual(v.pending.map((p) => p.title), ['Later'])
  assert.equal(v.pending[0].isOpen, false)
  // Each item says the place it belongs to, so the panel can group the items by place.
  assert.equal(v.pending[0].place.name, path.basename(w.project))
  assert.deepEqual(v.sessions.map((s) => s.name), ['Live work title', 'Old work'])
  assert.equal(v.sessions[0].running.status, 'busy')
  assert.deepEqual([v.sessions[1].done, v.sessions[1].total], [0, 0])

  // A terminal with no running agent session has no current board.
  assert.equal(JSON.parse(board(w, ['view', '--cwd', w.project, '--terminal', 't2']).out).current, null)
})

test('the view lists the folder\'s Codex, Copilot and pi sessions too, each with how to resume it', () => {
  const w = world()
  const jsonl = (file, lines) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  const codexMeta = (id, cwd, source) => ({ type: 'session_meta', payload: { id, cwd, source, timestamp: '2026-05-01T00:00:00Z' } })
  const asked = (message) => ({ type: 'event_msg', payload: { type: 'user_message', message } })
  jsonl(path.join(w.codex, 'sessions', '2026', '05', '01', 'rollout-a.jsonl'), [codexMeta('cx-1', w.project, 'cli'), asked('Fix the build')])
  jsonl(path.join(w.codex, 'sessions', '2026', '05', '01', 'rollout-b.jsonl'), [codexMeta('cx-exec', w.project, 'exec'), asked('scripted')])
  jsonl(path.join(w.codex, 'sessions', '2026', '05', '02', 'rollout-c.jsonl'), [codexMeta('cx-else', path.join(w.base, 'other'), 'cli'), asked('elsewhere')])
  jsonl(path.join(w.codex, 'sessions', '2026', '05', '02', 'rollout-d.jsonl'), [codexMeta('cx-quiet', w.project, 'cli')])

  const state = (id, cwd, name, extra = []) => {
    const dir = path.join(w.copilot, 'session-state', id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'workspace.yaml'), [`id: ${id}`, `cwd: ${cwd}`, `name: ${name}`, 'created_at: 2026-06-01T00:00:00.000Z', 'updated_at: 2026-06-01T00:05:00.000Z', ''].join('\n'))
    for (const f of extra) fs.writeFileSync(path.join(dir, f), '')
  }
  state('cp-1', w.project, "'It''s the copilot one'")
  state('cp-live', w.project, 'Live copilot', [`inuse.${process.pid}.lock`])
  state('cp-else', path.join(w.base, 'other'), 'Elsewhere')

  const piDir = path.join(w.pi, 'sessions', `--${w.project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)
  const piHead = (id) => ({ type: 'session', version: 3, id, timestamp: '2026-07-01T00:00:00Z', cwd: w.project })
  const piSays = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } })
  jsonl(path.join(piDir, '2026-07-01_pi-1.jsonl'), [piHead('pi-1'), piSays('Plan the release')])
  jsonl(path.join(piDir, '2026-07-01_pi-2.jsonl'), [piHead('pi-2'), piSays('first words'), { type: 'session_info', name: 'Named by me' }])
  jsonl(path.join(piDir, '2026-07-01_pi-3.jsonl'), [piHead('pi-3')])

  const v = JSON.parse(board(w, ['view', '--cwd', w.project]).out)
  const by = Object.fromEntries(v.sessions.map((s) => [s.id, s]))
  assert.deepEqual(Object.keys(by).sort(), ['cp-1', 'cp-live', 'cx-1', 'pi-1', 'pi-2'])
  assert.deepEqual([by['cx-1'].agent, by['cx-1'].name, by['cx-1'].resume, by['cx-1'].running], ['codex', 'Fix the build', ['resume', 'cx-1'], null])
  assert.deepEqual([by['cp-1'].agent, by['cp-1'].name, by['cp-1'].resume, by['cp-1'].running], ['copilot', "It's the copilot one", ['--resume=cp-1'], null])
  assert.equal(by['cp-1'].mtimeMs, Date.parse('2026-06-01T00:05:00.000Z'))
  assert.ok(by['cp-live'].running)
  assert.deepEqual([by['pi-1'].agent, by['pi-1'].name, by['pi-1'].resume], ['pi', 'Plan the release', ['--session', 'pi-1']])
  assert.equal(by['pi-2'].name, 'Named by me')
})

test('a Claude session in the view says its agent and how to resume it', () => {
  const w = world()
  transcript(w, w.project, 'c1', [{ type: 'mode', timestamp: '2026-03-01T00:00:00Z', entrypoint: 'cli' }, { type: 'user' }, { type: 'custom-title', customTitle: 'Claude work' }])
  const [s] = JSON.parse(board(w, ['view', '--cwd', w.project]).out).sessions
  assert.deepEqual([s.agent, s.resume], ['claude', ['--resume', 'c1']])
})

test('session-delete removes a closed session and its board, and refuses a running one', () => {
  const w = world()
  transcript(w, w.project, 'gone', [{ type: 'user' }])
  fs.mkdirSync(path.join(w.claude, 'projects', w.project.replace(/[^a-zA-Z0-9]/g, '-'), 'gone', 'subagents'), { recursive: true })
  board(w, ['add', 'x'], { session: 'gone' })
  assert.equal(board(w, ['session-delete', 'gone', '--cwd', w.project]).code, 0)
  assert.equal(loadSession(openStore(w.store), 'gone'), null)
  running(w, 7, 'busy', w.project)
  transcript(w, w.project, 'busy', [{ type: 'user' }])
  assert.equal(board(w, ['session-delete', 'busy', '--cwd', w.project]).code, 1)
})

test('fail ends a task as failed with its reason, and block keeps it waiting', () => {
  const w = world()
  board(w, ['add', 'Push', '--status', 'in_progress'])
  board(w, ['add', 'Ask about visibility'])
  board(w, ['fail', '2', '--note', 'remote refused'])
  const out = board(w, ['block', '3', '--note', 'public or private?']).out
  assert.match(out, /#2 ✖ Push\n#3 ⏸ Ask about visibility/)
  const [push, ask] = boardOf(w).tasks
  assert.equal(push.status, 'failed')
  assert.equal(push.note, 'remote refused')
  assert.equal(typeof push.endedAt, 'number')
  assert.equal(ask.status, 'blocked')
  assert.equal(ask.endedAt, undefined)
})

test('sessions come in this order: this one, the other open ones, then the closed ones', () => {
  const w = world()
  board(w, ['add', 'x'], { session: 'me', terminal: 't1' })
  running(w, 1, 'me', w.project)
  running(w, 2, 'open-old', w.project)
  const at = (iso) => ({ type: 'mode', timestamp: iso, entrypoint: 'cli' })
  transcript(w, w.project, 'me', [at('2026-01-01T00:00:00Z'), { type: 'user' }, { type: 'ai-title', aiTitle: 'Me' }])
  transcript(w, w.project, 'closed-new', [at('2026-05-01T00:00:00Z'), { type: 'user' }, { type: 'ai-title', aiTitle: 'Closed new' }])
  transcript(w, w.project, 'open-old', [at('2026-02-01T00:00:00Z'), { type: 'user' }, { type: 'ai-title', aiTitle: 'Open old' }])
  transcript(w, w.project, 'closed-old', [at('2026-03-01T00:00:00Z'), { type: 'user' }, { type: 'ai-title', aiTitle: 'Closed old' }])
  const v = JSON.parse(board(w, ['view', '--cwd', w.project, '--terminal', 't1']).out)
  assert.deepEqual(v.sessions.map((s) => s.name), ['Me', 'Open old', 'Closed new', 'Closed old'])
})

test('a new goal opens a new group once the current one has tasks, and --same renames it', () => {
  const w = world()
  board(w, ['goal', 'First request'])
  assert.match(board(w, ['goal', 'First request, renamed']).out, /goal set on #1\n/)
  board(w, ['add', 'Step A'])
  assert.match(board(w, ['goal', 'Second', 'request']).out, /new group #3\n/)
  board(w, ['add', 'Step B'])
  board(w, ['goal', 'Second request, better', '--same'])
  board(w, ['add', 'Step A2', '--group', '1'])
  const out = board(w, ['list']).out
  assert.match(out, /#1 First request, renamed — 0\/2 done\n#3 Goal: Second request, better\n#4 ○ Step B/)
  const record = boardOf(w)
  assert.deepEqual(record.groups.map((g) => g.goal), ['First request, renamed', 'Second request, better'])
  assert.deepEqual(record.tasks.map((t) => t.id + ' ' + t.group), ['2 1', '4 3', '5 1'])
  assert.equal(record.goal, 'Second request, better')
  assert.match(board(w, ['add', 'x', '--group', '99']).out, /no group #99/)
})

// A store as schema 1 left it: tasks named P and four base-36 characters, and the ids that groups and
// steps had in the JSON store before it.
const SCHEMA_1 = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, agent TEXT, terminal TEXT, cwd TEXT, transcript TEXT,
  activity TEXT, turn TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, detail TEXT,
  stage TEXT NOT NULL, stage_at INTEGER, done_at INTEGER, created_at INTEGER NOT NULL,
  origin_session TEXT, origin_cwd TEXT NOT NULL, origin_home TEXT, origin_name TEXT,
  session_id TEXT, session_cwd TEXT, session_at INTEGER,
  repo TEXT, branch TEXT, base TEXT, base_sha TEXT, web TEXT,
  issue INTEGER, pr_number INTEGER, pr_url TEXT, pr_state TEXT, pause_reason TEXT, pause_at INTEGER
);
CREATE INDEX tasks_session ON tasks (session_id);
CREATE TABLE task_events (
  task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  at INTEGER NOT NULL, from_stage TEXT, to_stage TEXT NOT NULL, by TEXT NOT NULL
);
CREATE INDEX task_events_task ON task_events (task_id, at);
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  goal TEXT NOT NULL, created_at INTEGER NOT NULL,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL, legacy_id TEXT
);
CREATE INDEX requests_session ON requests (session_id);
CREATE INDEX requests_task ON requests (task_id);
CREATE TABLE steps (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  title TEXT NOT NULL, status TEXT NOT NULL, phase TEXT, detail TEXT, note TEXT,
  started_at INTEGER, ended_at INTEGER, ops TEXT NOT NULL, git TEXT, position INTEGER NOT NULL, legacy_id TEXT
);
CREATE INDEX steps_session ON steps (session_id, position);
CREATE INDEX steps_request ON steps (request_id);
INSERT INTO meta (key, value) VALUES ('next_id', 3);
PRAGMA user_version = 1;
`

// Two tasks, the older one with the later id, taken by s1, whose request #1 works for it with step #2.
function storeOfSchema1(w) {
  const now = Date.now()
  fs.mkdirSync(w.store, { recursive: true })
  const db = new DatabaseSync(path.join(w.store, 'board.db'))
  db.exec(SCHEMA_1)
  const task = db.prepare('INSERT INTO tasks (id, title, stage, stage_at, created_at, origin_session, origin_cwd, origin_name, session_id, session_cwd, session_at, issue) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  task.run('P0zz9', 'Taken task', 'progress', now - 60, now - 2000, 'old', w.project, 'Old', 's1', w.project, now - 70, 4)
  task.run('P0001', 'Put off', 'backlog', now - 1500, now - 1500, 'old', w.project, 'Old', null, null, null, null)
  const event = db.prepare('INSERT INTO task_events (task_id, at, from_stage, to_stage, by) VALUES (?, ?, ?, ?, ?)')
  event.run('P0zz9', now - 2000, null, 'backlog', 'cli')
  event.run('P0zz9', now - 60, 'backlog', 'progress', 'cli')
  event.run('P0001', now - 1500, null, 'backlog', 'cli')
  db.prepare("INSERT INTO sessions (id, agent, terminal, cwd, updated_at) VALUES ('s1', 'claude-code', 't1', ?, ?)").run(w.project, now)
  db.prepare("INSERT INTO requests (id, session_id, goal, created_at, task_id, legacy_id) VALUES (1, 's1', 'Taken task', ?, 'P0zz9', 'TA')").run(now - 100)
  db.prepare("INSERT INTO steps (id, request_id, session_id, title, status, note, ops, position, legacy_id) VALUES (2, 1, 's1', 'Taken task', 'in_progress', 'from pending P0zz9', '[]', 0, 'TA1')").run()
  db.close()
}

test('a store of schema 1 numbers its tasks in the order they were made, and what names them follows', () => {
  const w = world()
  storeOfSchema1(w)
  assert.match(board(w, ['tasks']).out, /^#3 \[progress\] Taken task #4\n#4 \[backlog\] Put off\n/)
  const [taken, putOff] = [itemOf(w, '3'), itemOf(w, '4')]
  assert.deepEqual([taken.id, taken.stage, taken.session.id, taken.issue, putOff.stage], ['3', 'progress', 's1', { number: 4 }, 'backlog'])
  assert.deepEqual(taskHistory(openStore(w.store), '3').map((e) => e.to), ['backlog', 'progress'])
  const s1 = boardOf(w, 's1')
  assert.deepEqual([s1.groups[0].taskId, s1.tasks[0].note], ['3', 'from pending #3'])
  assert.match(board(w, ['add', 'Next']).out, /added #5\n/)
  const db = openStore(w.store)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10)
  const columns = (table) => db.prepare('SELECT name, type FROM pragma_table_info(?)').all(table).map((c) => c.name + ' ' + c.type)
  assert.ok(!columns('requests').includes('legacy_id TEXT') && !columns('steps').includes('legacy_id TEXT'))
  assert.ok(columns('tasks').includes('id INTEGER') && columns('task_events').includes('task_id INTEGER'))
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.match(board(w, ['done', 'TA1']).out, /TA1 is not an id: ids are numbers, like 12 \(board list shows them\)\./)
})

test('commands that start at once on a store of schema 1 upgrade it once', async () => {
  const w = world()
  storeOfSchema1(w)
  const env = { ...process.env, AGENT_BOARD_HOME: w.store, CLAUDE_CONFIG_DIR: w.claude, AGENT_BOARD_NO_REFRESH: '1' }
  const run = () => new Promise((resolve) => spawn(process.execPath, [CLI, 'view', '--cwd', w.project], { env, stdio: 'ignore' }).on('exit', resolve))
  assert.deepEqual(await Promise.all([run(), run(), run(), run()]), [0, 0, 0, 0])
  assert.deepEqual(listTasks(openStore(w.store)).map((it) => it.id).sort(), ['3', '4'])
  assert.match(board(w, ['add', 'After']).out, /added #5\n/)
})

test('pending follows the place: a workspace root sees it all, a space or devspace sees itself and what is inside', async () => {
  const { locate, pendingInScope } = await import('../lib/model.js')
  const workspaces = [{ name: 'businet', roots: ['D:/businet'] }]
  const item = (id, cwd, home) => ({ id, createdAt: 1, origin: { cwd, ...(home ? { home } : {}) } })
  const items = [
    item('root', 'D:/businet'),
    item('dev', 'D:/businet/pulso-devspace'),
    item('api', 'D:/businet/pulso-devspace/repos/pulso-api'),
    item('apiSub', 'D:/businet/pulso-devspace/repos/pulso-api/src'),
    item('web', 'D:/businet/pulso-devspace/repos/pulso-web'),
    item('other', 'D:/businet/enmibarrio-devspace'),
    item('tool', 'D:/businet/tools'),
    item('moved', 'D:/businet', 'D:/businet/tools'),
  ]
  const seen = (cwd, devspace = null) => pendingInScope(items, locate(cwd, workspaces, devspace).scope).map((it) => it.id).sort()
  assert.deepEqual(seen('D:/businet'), ['api', 'apiSub', 'dev', 'moved', 'other', 'root', 'tool', 'web'])
  assert.deepEqual(seen('D:/businet/pulso-devspace', 'D:/businet/pulso-devspace'), ['api', 'apiSub', 'dev', 'web'])
  assert.deepEqual(seen('D:/businet/pulso-devspace/repos/pulso-api/src', 'D:/businet/pulso-devspace'), ['api', 'apiSub'])
  // A folder of the workspace that is not a devspace is a space of its own, its subfolders included.
  assert.deepEqual(seen('D:/businet/tools'), ['moved', 'tool'])
  assert.deepEqual(seen('D:/businet/tools/scripts'), ['moved', 'tool'])
  // Repositories side by side in a plain folder are spaces of their own.
  const repos = [item('a', 'D:/businet/repos/a'), item('aSub', 'D:/businet/repos/a/src'), item('b', 'D:/businet/repos/b')]
  const inRepo = (cwd, repo) => pendingInScope(repos, locate(cwd, workspaces, null, repo).scope).map((it) => it.id).sort()
  assert.deepEqual(inRepo('D:/businet/repos/a', 'D:/businet/repos/a'), ['a', 'aSub'])
  assert.deepEqual(inRepo('D:/businet/repos/a/src', 'D:/businet/repos/a'), ['a', 'aSub'])
  assert.deepEqual(inRepo('D:/businet/repos', null), ['a', 'aSub', 'b'])
})

test('a linked worktree belongs to its repository', async () => {
  const { homeOf } = await import('../lib/git.js')
  const w = world()
  const linked = path.join(w.base, 'linked')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'side', linked], { cwd: w.project })
  fs.mkdirSync(path.join(linked, 'src'))
  const same = (a, b) => assert.equal(path.resolve(a).toLowerCase(), path.resolve(b).toLowerCase())
  same(homeOf(path.join(linked, 'src')), path.join(w.project, 'src'))
  same(homeOf(w.project), w.project)
  same(homeOf(w.base), w.base)
})

test('a board goes to the kanban column of its newest group', async () => {
  const { stageOf } = await import('../lib/model.js')
  const board = (...statuses) => ({
    groups: [{ id: '1', goal: 'old' }, { id: '3', goal: 'new' }],
    tasks: [{ id: '2', group: '1', status: 'in_progress' }, ...statuses.map(([status, phase], i) => ({ id: String(4 + i), group: '3', status, phase }))],
  })
  assert.equal(stageOf(board()), 'backlog')
  assert.equal(stageOf(board(['pending'], ['pending'])), 'todo')
  assert.equal(stageOf(board(['done'], ['pending'])), 'progress')
  assert.equal(stageOf(board(['blocked'], ['pending'])), 'progress')
  assert.equal(stageOf(board(['done'], ['in_progress', 'reviewing'])), 'review')
  assert.equal(stageOf(board(['done'], ['failed'])), 'done')
})

test('a request being worked on is in progress until its plan exists, and an answered one is done', async () => {
  const { stageOf } = await import('../lib/model.js')
  const finished = { groups: [{ id: '1', goal: 'first' }], tasks: [{ id: '2', group: '1', status: 'done' }] }
  const empty = { groups: [], tasks: [] }
  const goalOnly = { groups: [{ id: '1', goal: 'no steps yet' }], tasks: [] }
  assert.equal(stageOf(empty, null), 'backlog', 'no request yet')
  assert.equal(stageOf(empty, { planned: false }), 'progress', 'working before the first board command')
  assert.equal(stageOf(finished, { planned: false }), 'progress', 'a second request, not the first one done')
  assert.equal(stageOf(goalOnly, { planned: true }), 'progress', 'a goal with no steps yet')
  assert.equal(stageOf(empty, { planned: false, ended: 1 }), 'done', 'a question answered without a board')
  assert.equal(stageOf(finished, { planned: true, ended: 1 }), 'done')
})

test('agents follows the turn: a new request hides the last one, and the end of the turn closes it', () => {
  const w = world()
  const gate = (event) => board(w, ['gate'], { input: JSON.stringify({ session_id: 's1', cwd: w.project, ...event }) }).out
  const agent = () => JSON.parse(board(w, ['agents', '--cwd', w.project]).out).agents[0]
  const stop = () => board(w, ['hook'], { input: JSON.stringify({ session_id: 's1', cwd: w.project, hook_event_name: 'Stop' }) })
  running(w, 1, 's1', w.project)
  board(w, ['hook'], { input: JSON.stringify({ session_id: 's1', cwd: w.project, hook_event_name: 'SessionStart' }) })
  assert.equal(agent().stage, 'backlog')

  gate({ hook_event_name: 'UserPromptSubmit', prompt: 'first' })
  assert.equal(agent().stage, 'progress', 'working before the board has the request')
  board(w, ['goal', 'First'])
  assert.equal(agent().stage, 'progress', 'a goal with no steps yet')
  board(w, ['add', 'Do it', '--status', 'done'])
  stop()
  assert.equal(agent().stage, 'done')

  gate({ hook_event_name: 'UserPromptSubmit', prompt: 'second' })
  board(w, ['hook'], { input: JSON.stringify({ session_id: 's1', cwd: w.project, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git log' } }) })
  const second = agent()
  assert.deepEqual([second.stage, second.goal, second.task, second.total], ['progress', '', null, 0], 'not the first request, done')
  assert.ok(second.activity, 'the card can show what it does')
  stop()
  assert.equal(agent().stage, 'done', 'answered without a new plan')
})

test('agents lists the open sessions inside the place, with their column, task and terminal', () => {
  const w = world()
  const sub = path.join(w.project, 'src')
  fs.mkdirSync(sub)
  const outside = path.join(w.base, 'elsewhere')
  fs.mkdirSync(outside)
  board(w, ['goal', 'Build it'], { session: 'busy', terminal: 't1' })
  board(w, ['add', 'Write code', '--status', 'done'], { session: 'busy', terminal: 't1' })
  board(w, ['add', 'Test it', '--status', 'in_progress', '--phase', 'testing'], { session: 'busy', terminal: 't1' })
  running(w, 1, 'busy', w.project)
  running(w, 2, 'fresh', sub)
  running(w, 3, 'away', outside)
  transcript(w, sub, 'fresh', [{ type: 'mode', timestamp: '2026-03-01T00:00:00Z', entrypoint: 'cli' }, { type: 'user' }, { type: 'ai-title', aiTitle: 'Fresh start' }])

  const v = JSON.parse(board(w, ['agents', '--cwd', w.project]).out)
  const byId = Object.fromEntries(v.agents.map((a) => [a.sessionId, a]))
  assert.deepEqual(Object.keys(byId).sort(), ['busy', 'fresh'])
  assert.equal(byId.busy.stage, 'progress')
  assert.equal(byId.busy.terminal, 't1')
  assert.deepEqual([byId.busy.done, byId.busy.total, byId.busy.task.title], [1, 2, 'Test it'])
  assert.equal(byId.fresh.stage, 'backlog')
  assert.equal(byId.fresh.name, 'Fresh start')
})

test('agents lists the place\'s tasks, and which open session works on each', () => {
  const w = world()
  const backlog = deferNew(w, 'Later')
  const taken = deferNew(w, 'Now')
  const old = deferNew(w, 'Long done')
  board(w, ['take', taken], { session: 'worker', terminal: 't7' })
  board(w, ['stage', old, 'done'])
  const db = openStore(w.store)
  writing(db, () => saveTask(db, { ...loadTask(db, old), doneAt: Date.now() - 8 * 24 * 3600 * 1000 }, 'test'))
  running(w, 1, 'worker', w.project)
  running(w, 2, 'loose', w.project)
  const v = JSON.parse(board(w, ['agents', '--cwd', w.project]).out)
  const tasks = Object.fromEntries(v.tasks.map((x) => [x.id, x]))
  assert.deepEqual(Object.keys(tasks).sort(), [backlog, taken].sort(), 'a task done over a week ago leaves the board')
  assert.equal(tasks[backlog].stage, 'backlog')
  assert.equal(path.resolve(tasks[backlog].from.cwd), path.resolve(w.project))
  assert.deepEqual([tasks[taken].stage, tasks[taken].session.open, tasks[taken].session.terminal], ['todo', true, 't7'])
  const agents = Object.fromEntries(v.agents.map((a) => [a.sessionId, a]))
  assert.deepEqual([agents.worker.work, agents.loose.work], [taken, null])
})

test('agents names the closed session of an open task, so the card can resume it', () => {
  const w = world()
  const id = deferNew(w, 'Now')
  board(w, ['goal', 'Fix the parser'], { session: 'worker', terminal: 't7' })
  board(w, ['take', id], { session: 'worker', terminal: 't7' })
  const task = JSON.parse(board(w, ['agents', '--cwd', w.project]).out).tasks.find((x) => x.id === id)
  assert.deepEqual([task.session.id, task.session.open, task.session.name], ['worker', false, 'Fix the parser'])
})

test('agents with the place * lists every place\'s tasks and open sessions', () => {
  const w = world()
  const other = path.join(w.base, 'elsewhere')
  fs.mkdirSync(other, { recursive: true })
  const here = deferNew(w, 'Here')
  const there = /as #(\d+)/.exec(board(w, ['defer', '--title', 'There', '--cwd', other], { session: 'far' }).out)[1]
  running(w, 1, 'near', w.project)
  running(w, 2, 'far', other)
  const v = JSON.parse(board(w, ['agents', '--cwd', '*']).out)
  assert.deepEqual(v.tasks.map((x) => x.id).sort(), [here, there].sort())
  assert.equal(path.resolve(v.tasks.find((x) => x.id === there).cwd), path.resolve(other))
  assert.deepEqual(v.agents.map((a) => a.sessionId).sort(), ['far', 'near'])
  const mine = JSON.parse(board(w, ['agents', '--cwd', w.project]).out)
  assert.deepEqual(mine.tasks.map((x) => x.id), [here], 'one place still sees only its own')
})

test('agents keeps to the asked folder when its siblings share a parent in the workspace', () => {
  const w = world()
  const root = path.join(w.base, 'ws')
  const mine = path.join(root, 'repos', 'mine')
  const sibling = path.join(root, 'repos', 'sibling')
  fs.mkdirSync(path.join(mine, 'src'), { recursive: true })
  fs.mkdirSync(sibling, { recursive: true })
  fs.mkdirSync(path.join(w.base, '.config', 'herdr-app'), { recursive: true })
  fs.writeFileSync(path.join(w.base, '.config', 'herdr-app', 'shared.json'), JSON.stringify({ workspaces: [{ name: 'ws', roots: [root] }] }))
  running(w, 1, 'here', mine)
  running(w, 2, 'inside', path.join(mine, 'src'))
  running(w, 3, 'next-door', sibling)

  const env = { ...process.env, AGENT_BOARD_HOME: w.store, CLAUDE_CONFIG_DIR: w.claude, USERPROFILE: w.base, HOME: w.base }
  const v = JSON.parse(execFileSync(process.execPath, [CLI, 'agents', '--cwd', mine], { cwd: w.project, env, encoding: 'utf8' }))
  assert.deepEqual(v.agents.map((a) => a.sessionId).sort(), ['here', 'inside'])
  assert.deepEqual(v.scope.roots, [mine.replace(/\//g, '\\').toLowerCase()])
})

test('a write retries a rename Windows refuses for a moment, and never leaves its temp file', async () => {
  const { writeJson } = await import('../lib/store.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-write-'))
  const file = path.join(dir, 'b.json')
  const rename = fs.renameSync
  const refuse = (times) => {
    let left = times
    fs.renameSync = (from, to) => {
      if (left-- > 0) throw Object.assign(new Error('busy'), { code: 'EPERM' })
      return rename(from, to)
    }
  }
  try {
    refuse(2)
    writeJson(file, { n: 1 })
    assert.deepEqual(read(file), { n: 1 })
    refuse(100)
    assert.throws(() => writeJson(file, { n: 2 }), { code: 'EPERM' })
    assert.deepEqual(read(file), { n: 1 })
  } finally {
    fs.renameSync = rename
  }
  assert.deepEqual(fs.readdirSync(dir), ['b.json'])
})

// herdr's Tasks tab watches the store's folder and reads it again on any change: a read that touched a
// file there (a titles cache rewritten, a WAL database's shared memory) would make it read forever.
test('reading the board twice leaves every file of the store as it was', async () => {
  const w = world()
  running(w, 1, 'busy', w.project)
  transcript(w, w.project, 'busy', [{ type: 'mode', timestamp: '2026-03-01T00:00:00Z', entrypoint: 'cli' }, { type: 'user' }, { type: 'ai-title', aiTitle: 'Busy' }])
  board(w, ['goal', 'Watched'], { session: 'busy' })
  board(w, ['add', 'Step', '--status', 'in_progress'], { session: 'busy' })
  const read = () => {
    board(w, ['agents', '--cwd', w.project])
    board(w, ['view', '--cwd', w.project, '--terminal', 't1'])
  }
  const files = () => fs.readdirSync(w.store, { recursive: true }).sort().map((name) => {
    const stat = fs.statSync(path.join(w.store, name))
    return [name, stat.size, stat.mtimeMs]
  })
  read()
  const first = files()
  assert.ok(first.some(([name]) => name.startsWith('cache')), 'the titles were read')
  const events = []
  const watcher = fs.watch(w.store, { recursive: true }, (type, name) => events.push(type + ' ' + name))
  read()
  await new Promise((resolve) => setTimeout(resolve, 500))
  watcher.close()
  assert.deepEqual(events, [], 'a watcher of the folder saw nothing')
  assert.deepEqual(files(), first)
})

test('a step or group is named by its number, with or without #', () => {
  const w = world()
  board(w, ['goal', 'Ids'])
  board(w, ['add', 'One'])
  board(w, ['add', 'Two'])
  board(w, ['start', '#2', '--phase', 'coding'])
  board(w, ['done', '2'])
  board(w, ['update', '#3', '--title', 'Two, renamed'])
  board(w, ['block', '3', '--note', 'waits'])
  assert.match(board(w, ['add', 'Before two', '--before', '#3']).out, /added #4\n/)
  assert.match(board(w, ['add', 'In group one', '--group', '#1']).out, /added #5\n/)
  board(w, ['add', 'Gone'])
  board(w, ['remove', '#6'])
  board(w, ['add', 'Later'])
  board(w, ['fail', '#7', '--note', 'no'])
  board(w, ['add', 'Put off'])
  assert.match(board(w, ['defer', '#8']).out, /deferred #8 as #9\n/)
  board(w, ['add', 'By ops'])
  board(w, ['ops', JSON.stringify([{ op: 'update', id: 10, status: 'done' }])])
  assert.match(board(w, ['list']).out, /#1 Goal: Ids\n#2 ✔ One\n#4 ○ Before two\n#3 ⏸ Two, renamed\n#5 ○ In group one\n#7 ✖ Later\n#10 ✔ By ops\n/)
  // An old id, and an id a shell took for a comment, answer with what to write instead.
  assert.match(board(w, ['done', 'TA1']).out, /TA1 is not an id: ids are numbers, like 12 \(board list shows them\)\./)
  assert.match(board(w, ['done']).out, /needs an id, like 12 \(a shell reads #12 as a comment: write 12 or "#12"\)/)
  // One sequence: a step's number names no group.
  assert.match(board(w, ['add', 'x', '--group', '2']).out, /no group #2\./)
})

test('two processes writing one board at once lose no write', async () => {
  const w = world()
  board(w, ['add', 'Running', '--status', 'in_progress'])
  gate(w, 's2', { hook_event_name: 'UserPromptSubmit' })
  // Each process waits for the same moment, then logs 20 tool calls on s1's running step and adds
  // 20 steps: reads, changes and writes that overlap.
  const script = path.join(w.base, 'writer.mjs')
  fs.writeFileSync(script, [
    "import { handleHook, runOps } from " + JSON.stringify(new URL('../board.mjs', import.meta.url).href),
    'const [root, project, tag, at] = process.argv.slice(2)',
    'while (Date.now() < Number(at));',
    'for (let i = 0; i < 20; i++) {',
    "  handleHook(root, { session_id: 's1', hook_event_name: 'PreToolUse', cwd: project, tool_name: 'Bash', tool_input: { description: tag + '-' + i } })",
    "  runOps(root, 's1', project, [{ op: 'add', title: tag + ' step ' + i }])",
    '}',
  ].join('\n'))
  const env = { ...process.env, CLAUDE_CONFIG_DIR: w.claude }
  const at = String(Date.now() + 1500)
  const run = (tag) => new Promise((resolve) => spawn(process.execPath, [script, w.store, w.project, tag, at], { env, stdio: 'inherit' }).on('exit', resolve))
  assert.deepEqual(await Promise.all([run('a'), run('b')]), [0, 0])
  const record = boardOf(w)
  const expected = (what) => ['a', 'b'].flatMap((tag) => Array.from({ length: 20 }, (_, i) => what(tag, i)))
  assert.deepEqual(record.tasks.slice(1).map((t) => t.title).sort(), expected((tag, i) => tag + ' step ' + i).sort(), 'every step added')
  assert.equal(new Set(record.tasks.map((t) => t.id)).size, 41, 'each with its own id')
  assert.deepEqual(record.tasks[0].ops.map((o) => o.label).sort(), expected((tag, i) => 'running ' + tag + '-' + i).sort(), 'every tool call of the running step')
})

test('agents with several --cwd answers each place as agents with one would', () => {
  const w = world()
  const outside = path.join(w.base, 'elsewhere')
  fs.mkdirSync(outside)
  board(w, ['goal', 'Build it'], { session: 'busy', terminal: 't1' })
  board(w, ['add', 'Test it', '--status', 'in_progress'], { session: 'busy', terminal: 't1' })
  running(w, 1, 'busy', w.project)
  running(w, 2, 'away', outside)
  const one = (cwd) => { const { now, ...rest } = JSON.parse(board(w, ['agents', '--cwd', cwd]).out); return rest }
  const many = JSON.parse(board(w, ['agents', '--cwd', w.project, '--cwd', outside]).out)
  assert.deepEqual(Object.keys(many.places), [w.project, outside])
  for (const cwd of [w.project, outside]) {
    const { now, ...rest } = many.places[cwd]
    assert.deepEqual(rest, one(cwd))
  }
})

// `board serve` on a free port, for one test: its base URL and a stop that waits for it to end.
async function served(w) {
  const env = { ...process.env, AGENT_BOARD_HOME: w.store, CLAUDE_CONFIG_DIR: w.claude, AGENT_BOARD_NO_REFRESH: '1' }
  const child = spawn(process.execPath, [CLI, 'serve', '--port', '0'], { cwd: w.project, env, stdio: ['ignore', 'pipe', 'inherit'] })
  const port = await new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
      const found = /listening on 127\.0\.0\.1:(\d+)/.exec(out)
      if (found) resolve(found[1])
    })
    child.once('exit', (code) => reject(new Error('serve exited with ' + code + ': ' + out)))
  })
  const ended = new Promise((resolve) => child.once('exit', resolve))
  return { base: 'http://127.0.0.1:' + port, stop: () => { child.kill(); return ended } }
}
const get = async (url) => (await fetch(url)).json()
const withoutNow = ({ now, ...rest }) => rest

test('the server answers view and agents as the CLI does', async (t) => {
  const w = world()
  board(w, ['goal', 'Build it'], { session: 'busy', terminal: 't1' })
  board(w, ['add', 'Test it', '--status', 'in_progress'], { session: 'busy', terminal: 't1' })
  running(w, 1, 'busy', w.project)
  const s = await served(w)
  t.after(s.stop)
  const q = encodeURIComponent(w.project)
  assert.deepEqual(withoutNow(await get(s.base + '/view?cwd=' + q + '&terminal=t1')), withoutNow(JSON.parse(board(w, ['view', '--cwd', w.project, '--terminal', 't1']).out)))
  assert.deepEqual(withoutNow(await get(s.base + '/agents?cwd=' + q)), withoutNow(JSON.parse(board(w, ['agents', '--cwd', w.project]).out)))
  const both = await get(s.base + '/agents?cwd=' + q + '&cwd=*')
  assert.deepEqual(Object.keys(both.places), [w.project, '*'])
})

test('a wait on the server ends when a command changes the board, and not before', async (t) => {
  const w = world()
  board(w, ['goal', 'Build it'])
  const s = await served(w)
  t.after(s.stop)
  const { version } = await get(s.base + '/health')
  const waiting = get(s.base + '/wait?since=' + version)
  const early = await Promise.race([waiting.then(() => 'woke'), new Promise((resolve) => setTimeout(() => resolve('still waiting'), 600))])
  assert.equal(early, 'still waiting')
  board(w, ['add', 'Test it'])
  const woke = await waiting
  assert.ok(woke.version > version)
  assert.deepEqual(await get(s.base + '/wait?since=' + (woke.version - 1)), { version: woke.version })
})

test('place moves a task to another folder, where no session has to exist', () => {
  const w = world()
  const other = path.join(w.base, 'other')
  fs.mkdirSync(other)
  execFileSync('git', ['init', '-q'], { cwd: other })
  const id = deferNew(w, 'Continue elsewhere')
  const pendingAt = (dir) => JSON.parse(board(w, ['view', '--cwd', dir]).out).pending.map((it) => String(it.id))
  assert.ok(pendingAt(w.project).includes(id))
  assert.match(board(w, ['place', id, other]).out, new RegExp('#' + id + ' placed in '))
  assert.equal(path.resolve(itemOf(w, id).origin.cwd), path.resolve(other))
  assert.equal(itemOf(w, id).origin.sessionId, 's1', 'it still remembers who put it off')
  assert.ok(pendingAt(other).includes(id))
  assert.ok(!pendingAt(w.project).includes(id))
  const r = board(w, ['place', id, path.join(w.base, 'missing')])
  assert.equal(r.code, 1)
  assert.match(r.out, /is not a folder/)
})
test('delete removes a task with its history, keeps the requests that worked for it, and stays in its place', () => {
  const w = world()
  const id = deferNew(w, 'Made by mistake')
  const kept = deferNew(w, 'Kept')
  board(w, ['take', id])
  assert.equal(boardOf(w).groups.at(-1).taskId, id)
  assert.match(board(w, ['ops', JSON.stringify([{ op: 'delete', id }, { op: 'add', title: 'Goes on' }])]).out, new RegExp('deleted #' + id + ' Made by mistake'))
  assert.equal(itemOf(w, id), null)
  assert.deepEqual(taskHistory(openStore(w.store), id), [])
  assert.equal(boardOf(w).groups.at(-1).taskId, undefined)
  assert.ok(boardOf(w).tasks.some((s) => s.title === 'Goes on'))
  assert.equal(itemOf(w, kept).title, 'Kept')
  assert.equal(board(w, ['delete', id]).code, 1)
  // A task of another place: only with --any.
  const other = { ...w, project: path.join(w.base, 'other') }
  fs.mkdirSync(other.project)
  assert.equal(board(other, ['delete', kept], { session: 's9' }).code, 1)
  assert.match(board(other, ['delete', kept, '--any'], { session: 's9' }).out, /deleted #/)
  assert.equal(itemOf(w, kept), null)
})

// A fake gh with an answer for a branch's pull request and another for the issues' query.
function fakeGitHub(t, w) {
  const script = path.join(w.base, 'gh.mjs')
  const file = path.join(w.base, 'gh.json')
  fs.writeFileSync(script, "import fs from 'node:fs'\nconst all = JSON.parse(fs.readFileSync(process.env.FAKE_GH, 'utf8'))\nprocess.stdout.write(JSON.stringify(process.argv[2] === 'api' ? all.issue && { data: { i0: { issue: all.issue } } } : all.pr))\n")
  process.env.AGENT_BOARD_GH = JSON.stringify([process.execPath, script])
  process.env.FAKE_GH = file
  t.after(() => { delete process.env.AGENT_BOARD_GH; delete process.env.FAKE_GH })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'], { cwd: w.project })
  return (pr, issue) => {
    fs.writeFileSync(file, JSON.stringify({ pr: pr ? [{ number: 57, state: pr, url: 'https://x/pull/57', closingIssuesReferences: [] }] : [], issue }))
    board(w, ['refresh-tasks'])
  }
}
const OPEN = { state: 'OPEN', stateReason: null }
const COMPLETED = { state: 'CLOSED', stateReason: 'COMPLETED' }
const NOT_PLANNED = { state: 'CLOSED', stateReason: 'NOT_PLANNED' }

test('discard ends a task with its reason, off the columns, and stage brings it back', () => {
  const w = world()
  const id = deferNew(w, 'Not needed')
  assert.match(board(w, ['discard', id, '--reason', 'Done another way']).out, /discarded #/)
  const item = itemOf(w, id)
  assert.deepEqual([item.stage, item.discard, item.doneAt > 0], ['discarded', { reason: 'Done another way' }, true])
  const [task] = JSON.parse(board(w, ['agents', '--cwd', w.project]).out).tasks
  assert.deepEqual([task.stage, task.discard], ['discarded', { reason: 'Done another way' }])
  assert.doesNotMatch(board(w, ['pending']).out, /Not needed/)
  board(w, ['stage', id, 'backlog'])
  const back = itemOf(w, id)
  assert.deepEqual([back.stage, back.discard, back.doneAt], ['backlog', undefined, undefined])
})

test('discard and stage reach a task of another place only with --any', () => {
  const w = world()
  const id = deferNew(w, 'Elsewhere')
  const other = { ...w, project: fs.mkdtempSync(path.join(os.tmpdir(), 'board-other-')) }
  assert.notEqual(board(other, ['discard', id], { session: 's9' }).code, 0)
  assert.equal(board(other, ['discard', id, '--any'], { session: 's9' }).code, 0)
  assert.equal(itemOf(w, id).stage, 'discarded')
  board(other, ['stage', id, 'todo', '--any'], { session: 's9' })
  assert.equal(itemOf(w, id).stage, 'todo')
})

test('a closed issue ends its task: completed in done, not planned in discarded, the backlog too', (t) => {
  for (const [issue, stage, discard] of [[COMPLETED, 'done', undefined], [NOT_PLANNED, 'discarded', { reason: 'Issue closed as not planned' }]]) {
    const w = world()
    const github = fakeGitHub(t, w)
    const id = deferNew(w, 'Waiting')
    board(w, ['link', id, '--issue', '12'])
    github(null, OPEN)
    assert.deepEqual([itemOf(w, id).stage, itemOf(w, id).issue], ['backlog', { number: 12, state: 'OPEN' }])
    github(null, issue)
    assert.deepEqual([itemOf(w, id).stage, itemOf(w, id).discard], [stage, discard])
  }
})

test('an issue closed while its pull request is open waits for it; a pull request closed with its issue open moves nothing', (t) => {
  const w = world()
  const github = fakeGitHub(t, w)
  execFileSync('git', ['checkout', '-q', '-b', 'feat/12-x'], { cwd: w.project })
  const id = deferNew(w, 'Reviewed')
  board(w, ['take', id])
  github('OPEN', OPEN)
  github('CLOSED', OPEN)
  assert.deepEqual([itemOf(w, id).stage, itemOf(w, id).pr.state], ['review', 'CLOSED'])
  github('OPEN', NOT_PLANNED)
  assert.equal(itemOf(w, id).stage, 'review')
  github('CLOSED', NOT_PLANNED)
  assert.equal(itemOf(w, id).stage, 'discarded')
  // Brought back by the person: what GitHub already said does not end it again; gh failing neither.
  board(w, ['stage', id, 'todo'])
  github('CLOSED', NOT_PLANNED)
  github('CLOSED', null)
  assert.equal(itemOf(w, id).stage, 'todo')
  github('MERGED', COMPLETED)
  assert.equal(itemOf(w, id).stage, 'done')
})
