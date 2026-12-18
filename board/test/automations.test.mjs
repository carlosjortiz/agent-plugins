// Run with: node --test   (from the board folder)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { nextRun, promptFor, readAnswer, timeOf } from '../lib/automations.js'

const CLI = fileURLToPath(new URL('../board.mjs', import.meta.url))

function world() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'board-auto-'))
  const w = { store: path.join(base, 'store'), claude: path.join(base, 'claude'), project: path.join(base, 'project') }
  fs.mkdirSync(w.project, { recursive: true })
  return w
}
function board(w, args, input) {
  const env = { ...process.env, AGENT_BOARD_HOME: w.store, CLAUDE_CONFIG_DIR: w.claude, HC_TERMINAL_ID: 't1', AGENT_BOARD_NO_REFRESH: '1' }
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { cwd: w.project, env, input: input && JSON.stringify(input), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) }
  } catch (error) {
    return { code: error.status, out: String(error.stdout) + String(error.stderr) }
  }
}
const all = (w) => JSON.parse(board(w, ['automations']).out)
const make = (w, ...flags) => /created #(\d+)/.exec(board(w, ['automation', 'new', '--prompt', 'Sum up yesterday', ...flags]).out)[1]
const start = (w, id, ...flags) => JSON.parse(board(w, ['automation', 'start', id, ...flags]).out)
const hook = (w, event, session, more = {}) => board(w, [event === 'UserPromptSubmit' ? 'gate' : 'hook'], { hook_event_name: event, session_id: session, cwd: w.project, ...more })
const runOf = (w, id) => all(w).runs.find((r) => r.id === id)

test('an automation is made, changed, paused and deleted, and says when it runs next', () => {
  const w = world()
  const id = make(w, '--at', '2030-01-07 09:00', '--every', 'weekdays', '--model', 'opus')
  const a = all(w).automations[0]
  assert.deepEqual([a.id, a.title, a.every, a.model, a.silent, a.paused, a.at], [id, 'Sum up yesterday', 'weekdays', 'opus', false, false, new Date(2030, 0, 7, 9, 0).getTime()])
  assert.match(board(w, ['automation', 'list']).out, /Sum up yesterday — 2030-01-07 09:00, every weekdays/)
  board(w, ['automation', 'edit', id, '--json', JSON.stringify({ title: 'Daily', every: 'once', silent: true, model: '' })])
  const b = all(w).automations[0]
  assert.deepEqual([b.title, b.every, b.silent, b.model, b.at], ['Daily', undefined, true, undefined, a.at])
  for (const bad of [['new', '--prompt', 'x'], ['new', '--prompt', 'x', '--at', 'soon'], ['edit', id, '--every', 'year'], ['edit', '999', '--title', 'x']]) assert.equal(board(w, ['automation', ...bad]).code, 1)
  board(w, ['automation', 'delete', id])
  assert.deepEqual(all(w).automations, [])
})

test('a due automation starts once, and its next time is set in the same write', () => {
  const w = world()
  const id = make(w, '--at', '2020-01-07 09:00', '--every', 'day')
  const { run, prompt } = start(w, id)
  assert.equal(run.outcome, 'running')
  assert.match(run.sessionId, /^[0-9a-f-]{36}$/)
  assert.match(prompt, /^Sum up yesterday\n\n---\n/)
  assert.ok(all(w).automations[0].at > Date.now())
  assert.equal(board(w, ['automation', 'start', id]).code, 1)
  // Once: no next time, and the automation stays with its run.
  const once = make(w, '--at', '2020-01-07 09:00')
  start(w, once)
  assert.equal(all(w).automations.find((a) => a.id === once).at, undefined)
})

test('a run takes its answer from the session, waits for a review, and follows the session until then', () => {
  const w = world()
  const { run } = start(w, make(w, '--at', '2020-01-07 09:00', '--every', 'day'))
  hook(w, 'UserPromptSubmit', run.sessionId, { prompt: 'x' })
  assert.equal(runOf(w, run.id).outcome, 'running')
  hook(w, 'Stop', run.sessionId, { last_assistant_message: '# Plan\n\nWhich first?\n\nAUTOMATION: needs-you' })
  let r = runOf(w, run.id)
  assert.deepEqual([r.outcome, r.waits, r.result, r.declared], ['need', true, '# Plan\n\nWhich first?', true])
  // The person answers in the session: it runs again, and the new answer takes its place.
  hook(w, 'UserPromptSubmit', run.sessionId, { prompt: 'payments' })
  assert.deepEqual([runOf(w, run.id).outcome, runOf(w, run.id).waits], ['running', false])
  hook(w, 'Stop', run.sessionId, { last_assistant_message: 'Payments first.\n\n`AUTOMATION: done`' })
  r = runOf(w, run.id)
  assert.deepEqual([r.outcome, r.waits, r.result], ['done', true, 'Payments first.'])
  board(w, ['automation', 'review', run.id])
  assert.equal(runOf(w, run.id).waits, false)
  hook(w, 'Stop', run.sessionId, { last_assistant_message: 'Something else' })
  assert.equal(runOf(w, run.id).result, 'Payments first.')
  board(w, ['automation', 'review', run.id, '--undo'])
  assert.equal(runOf(w, run.id).waits, true)
})

test('a silent run waits for nobody unless it failed, needs the person, or did not say how it went', () => {
  const w = world()
  const id = make(w, '--at', '2020-01-07 09:00', '--every', 'day', '--silent', 'true')
  const end = (message) => {
    const { run } = start(w, id, '--force')
    hook(w, 'Stop', run.sessionId, { last_assistant_message: message })
    const waits = runOf(w, run.id).waits
    board(w, ['automation', 'review', run.id])
    return waits
  }
  assert.deepEqual([end('Clean.\nAUTOMATION: done'), end('No.\nAUTOMATION: failed'), end('Clean.')], [false, true, true])
  const { run } = start(w, id, '--force')
  hook(w, 'SessionEnd', run.sessionId)
  assert.deepEqual([runOf(w, run.id).outcome, runOf(w, run.id).waits], ['failed', true])
})

test('a time whose run before is still open is skipped, and Zen is used by one run at a time', () => {
  const w = world()
  const past = ['--at', '2020-01-07 09:00', '--every', 'day']
  const a = make(w, ...past, '--browser', 'true')
  const first = start(w, a).run
  board(w, ['automation', 'edit', a, '--at', '1577869200000'])
  assert.match(start(w, a).skipped.note, /still going/)
  assert.equal(board(w, ['automation', 'start', a, '--force']).code, 1)
  const b = make(w, ...past, '--browser', 'true')
  assert.deepEqual(start(w, b), { wait: true })
  assert.ok(all(w).automations.find((x) => x.id === b).at < Date.now())
  hook(w, 'Stop', first.sessionId, { last_assistant_message: 'ok\nAUTOMATION: done' })
  assert.equal(start(w, b).run.outcome, 'running')
})

test('an automation keeps its session open only when it says so', () => {
  const w = world()
  const closes = make(w, '--at', '2020-01-07 09:00')
  const stays = make(w, '--at', '2020-01-07 09:00', '--keep-open', 'true')
  const by = (id) => all(w).automations.find((a) => a.id === id).keepOpen
  assert.deepEqual([by(closes), by(stays)], [false, true])
  board(w, ['automation', 'edit', stays, '--json', JSON.stringify({ keepOpen: false })])
  assert.equal(by(stays), false)
})

test('a paused automation does not start, and comes back at its next time', () => {
  const w = world()
  const id = make(w, '--at', '2020-01-07 09:00', '--every', 'day')
  board(w, ['automation', 'pause', id])
  assert.equal(board(w, ['automation', 'start', id]).code, 1)
  board(w, ['automation', 'resume', id])
  assert.ok(all(w).automations[0].at > Date.now())
})

test('an answer gives up its last line only when that line says how it went', () => {
  assert.deepEqual(readAnswer('Hi\n**AUTOMATION: failed**\n'), { result: 'Hi', outcome: 'failed', declared: true })
  assert.equal(readAnswer('AUTOMATION: done\na\nb\nc\nd').declared, false)
  assert.equal(readAnswer(undefined).result, '')
  assert.match(promptFor({ prompt: 'p' }), /needs-you/)
})

test('times read as local, and what repeats skips the times it missed', () => {
  const now = new Date(2026, 11, 16, 10, 0).getTime() // a Wednesday
  assert.equal(timeOf('09:00', now), new Date(2026, 11, 17, 9, 0).getTime())
  assert.equal(timeOf('2026-02-30 08:00', now), null)
  const at = new Date(2026, 11, 11, 9, 0).getTime() // the Friday before
  assert.equal(nextRun(at, 'week', now), new Date(2026, 11, 18, 9, 0).getTime())
  assert.equal(nextRun(at, 'hour', now), new Date(2026, 11, 16, 11, 0).getTime())
  assert.equal(nextRun(at, 'weekdays', new Date(2026, 11, 18, 10, 0).getTime()), new Date(2026, 11, 21, 9, 0).getTime())
})

test('a store of schema 6 keeps its tasks and gets the automations', () => {
  const w = world()
  const id = /as #(\d+)/.exec(board(w, ['defer', '--title', 'Kept', '--session', 's1']).out)[1]
  const db = new DatabaseSync(path.join(w.store, 'board.db'))
  db.exec('ALTER TABLE tasks DROP COLUMN issue_state; ALTER TABLE tasks DROP COLUMN discard_reason; DROP TABLE runs; DROP TABLE automations; ALTER TABLE tasks ADD COLUMN schedule TEXT; ALTER TABLE tasks ADD COLUMN run TEXT; PRAGMA user_version = 6')
  db.close()
  assert.match(board(w, ['tasks', '--session', 's1']).out, new RegExp('#' + id + ' \\[backlog\\] Kept'))
  make(w, '--at', '09:00')
  assert.equal(all(w).automations.length, 1)
})

test('an automation notifies unless told not to, its runs take it along, and the agent knows who reads it', () => {
  const w = world()
  const past = ['--at', '2020-01-07 09:00', '--every', 'day']
  const told = start(w, make(w, ...past)), quiet = start(w, make(w, ...past, '--notify', 'false')), silent = start(w, make(w, ...past, '--silent', 'true'))
  assert.deepEqual([told.run.notify, quiet.run.notify], [true, false])
  assert.equal(runOf(w, quiet.run.id).notify, false)
  assert.match(told.prompt, /is notified when it is ready/)
  assert.match(quiet.prompt, /nothing tells them/)
  assert.match(silent.prompt, /Nobody expects this answer/)
})

test('a store of schema 7 keeps its automations, which go on notifying and close their sessions', () => {
  const w = world()
  const id = make(w, '--at', '09:00', '--every', 'day')
  const db = new DatabaseSync(path.join(w.store, 'board.db'))
  db.exec('ALTER TABLE tasks DROP COLUMN issue_state; ALTER TABLE tasks DROP COLUMN discard_reason; ALTER TABLE automations DROP COLUMN notify; ALTER TABLE automations DROP COLUMN keep_open; ALTER TABLE runs DROP COLUMN notify; PRAGMA user_version = 7')
  db.close()
  assert.deepEqual(all(w).automations.map((a) => [a.id, a.notify, a.keepOpen]), [[id, true, false]])
})
