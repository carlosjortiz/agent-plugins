// Automations: prompts an agent runs by itself, once or again and again, each run's answer kept for the
// person to read. herdr starts them (herdr-config's my-brand and scripts/automations.mjs) and shows them
// (its Automations view); the board keeps them and, through Claude Code's hooks, catches how each run ends.
//
//   Automation = { id, title, prompt, cwd, at?, every?, agent?, agentRun?, model?, silent, notify, browser, keepOpen, paused, createdAt }
//     at: its next time; none once a one-time automation ran. every: EVERY, none for once.
//     silent: its answer waits for nobody, unless the run failed or needs the person.
//     notify: the person is told when an answer that waits for them is ready (one that failed or needs
//     them is always told).
//     browser: it uses the shared Zen window, so it waits while another such run is under way.
//     keepOpen: its session stays open when the run is done, for the person to go on with the agent;
//     otherwise herdr closes it then (its answer is kept here).
//   Run = { id, automationId, dueAt, startedAt, endedAt?, outcome, declared, silent, notify, reviewedAt?, sessionId?, tab?, result?, note? }
//     outcome: OUTCOMES. declared: the agent said how it ended (MARK), else it is taken as done and waits
//     for the person whatever `silent` says. A run's answer follows its session until it is reviewed:
//     a later turn (the person answered it) replaces it.
import { randomUUID } from 'node:crypto'
import { nextId } from './store.js'

export const EVERY = ['hour', 'day', 'weekdays', 'week']
export const OUTCOMES = ['running', 'done', 'need', 'failed', 'skipped']
const MARKS = { done: 'done', 'needs-you': 'need', failed: 'failed' }
const KEEP = 90 * 24 * 60 * 60 * 1000
// A run whose session is not there this long after its start never came up, or is gone.
const LOST_AFTER = 3 * 60 * 1000

// ---------- times ----------

// A time as the command line gives it, in local time: milliseconds, '09:00' (today, or tomorrow when
// that has passed) or '2026-12-17 09:00'. null when it is none of them.
export function timeOf(value, now) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  const text = String(value ?? '').trim()
  if (/^\d{10,}$/.test(text)) return Number(text)
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (clock) {
    if (Number(clock[1]) > 23 || Number(clock[2]) > 59) return null
    const d = new Date(now)
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(text)
  if (!full) return null
  const [y, mo, day, h, mi] = full.slice(1).map(Number)
  const d = new Date(y, mo - 1, day, h, mi, 0, 0)
  return d.getMonth() === mo - 1 && d.getDate() === day && h < 24 && mi < 60 ? d.getTime() : null
}

// The next time after `now` of what ran at `at`: the same local time of day, one step of `every` at a
// time, so the runs missed while nothing looked are skipped, not made up for.
export function nextRun(at, every, now) {
  const d = new Date(at)
  do {
    if (every === 'hour') d.setHours(d.getHours() + 1)
    else d.setDate(d.getDate() + (every === 'week' ? 7 : 1))
  } while (d.getTime() <= now || (every === 'weekdays' && [0, 6].includes(d.getDay())))
  return d.getTime()
}

// ---------- the prompt and the answer ----------

const MARK = /^\s*[*_`]*AUTOMATION:\s*(done|needs-you|failed)[*_`.]*\s*$/i

// What the agent is told of who reads its answer, by how the automation ends.
function readerOf({ silent, notify }) {
  if (silent) return 'Nobody expects this answer: it is kept as a record, so keep it brief. The person is told only if it failed or needs them. '
  if (notify) return 'The person is waiting for this answer and is notified when it is ready: its first sentence, after any title, is what the notification shows, so put what matters most there. '
  return 'The person reads this answer when they look at their automations; nothing tells them it is ready. '
}

export function promptFor(automation) {
  return automation.prompt + '\n\n---\n'
    + 'This is an automation: it runs with nobody watching, and the person reads only your last message, later. '
    + readerOf(automation)
    + 'Write the whole answer in that message, in Markdown and in the language of the request; ```mermaid blocks are drawn. '
    + 'End it with one line that says how it went: `AUTOMATION: done`, `AUTOMATION: needs-you` (you need an answer, a decision or a login) or `AUTOMATION: failed`. With either of the last two, open the message with what you need or what failed: the person is notified with that first sentence.'
}

// An agent's last message as a run keeps it: the text without the line that says how it went, and that.
export function readAnswer(text) {
  const lines = String(text ?? '').trimEnd().split(/\r?\n/)
  const at = lines.findLastIndex((l) => MARK.test(l))
  // Only near the end: a message that quotes the line earlier says nothing with it.
  if (at < 0 || lines.slice(at + 1).filter((l) => l.trim()).length > 2) return { result: lines.join('\n').trim(), outcome: 'done', declared: false }
  const outcome = MARKS[MARK.exec(lines[at])[1].toLowerCase()]
  return { result: [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n').replace(/\n\s*---\s*$/, '').trim(), outcome, declared: true }
}

// Whether a run waits for the person: it failed, needs them, or its answer is to be reviewed.
export function waits(run) {
  if (run.reviewedAt || run.outcome === 'running' || run.outcome === 'skipped') return false
  return run.outcome !== 'done' || !run.silent || !run.declared
}

// ---------- the tables ----------

const AUTOMATION = { id: 'id', title: 'title', prompt: 'prompt', cwd: 'cwd', at: 'at', every: 'every', agent: 'agent', agentRun: 'agent_run', model: 'model', silent: 'silent', notify: 'notify', browser: 'browser', keepOpen: 'keep_open', paused: 'paused', createdAt: 'created_at' }
const RUN = { id: 'id', automationId: 'automation_id', dueAt: 'due_at', startedAt: 'started_at', endedAt: 'ended_at', outcome: 'outcome', declared: 'declared', silent: 'silent', notify: 'notify', reviewedAt: 'reviewed_at', sessionId: 'session_id', tab: 'tab', result: 'result', note: 'note' }
const FLAGS = new Set(['silent', 'notify', 'browser', 'keepOpen', 'paused', 'declared'])
const IDS = new Set(['id', 'automationId'])

function read(fields, row) {
  const out = {}
  for (const [key, column] of Object.entries(fields)) {
    const value = row[column]
    if (FLAGS.has(key)) out[key] = Boolean(value)
    else if (value !== null && value !== undefined) out[key] = IDS.has(key) ? String(value) : key === 'agentRun' ? JSON.parse(value) : value
  }
  return out
}

function write(db, table, fields, item) {
  const keys = Object.keys(fields), columns = Object.values(fields)
  const values = keys.map((k) => item[k] === undefined || item[k] === null ? (FLAGS.has(k) ? 0 : null)
    : FLAGS.has(k) ? Number(Boolean(item[k])) : IDS.has(k) ? Number(item[k]) : k === 'agentRun' ? JSON.stringify(item[k]) : item[k])
  db.prepare('INSERT INTO ' + table + ' (' + columns.join(', ') + ') VALUES (' + columns.map(() => '?').join(', ') + ') ON CONFLICT (id) DO UPDATE SET '
    + columns.filter((c) => c !== 'id').map((c) => c + ' = excluded.' + c).join(', ')).run(...values)
}

export const listAutomations = (db) => db.prepare('SELECT * FROM automations ORDER BY at IS NULL, at, id').all().map((r) => read(AUTOMATION, r))
export const listRuns = (db) => db.prepare('SELECT * FROM runs ORDER BY started_at DESC, id DESC').all().map((r) => read(RUN, r))
const one = (db, table, fields, id) => {
  const n = /^#?(\d+)$/.exec(String(id ?? '').trim())
  const row = n && db.prepare('SELECT * FROM ' + table + ' WHERE id = ?').get(Number(n[1]))
  if (!row) throw new Error('no ' + table.slice(0, -1) + ' ' + (n ? '#' + n[1] : JSON.stringify(id ?? '')))
  return read(fields, row)
}
export const loadRun = (db, id) => one(db, 'runs', RUN, id)

// ---------- what changes them (each call inside the caller's write transaction) ----------

function checked(item, fields, now) {
  const next = { ...item }
  for (const key of ['title', 'prompt', 'cwd']) {
    if (fields[key] === undefined) continue
    if (typeof fields[key] !== 'string' || !fields[key].trim()) throw new Error(key + ' must be text')
    next[key] = fields[key].trim()
  }
  for (const key of ['agent', 'model']) {
    if (fields[key] === undefined) continue
    if (fields[key]) next[key] = String(fields[key]).trim()
    else delete next[key]
  }
  if (fields.agentRun !== undefined) {
    if (fields.agentRun === null) delete next.agentRun
    else if (!Array.isArray(fields.agentRun) || !fields.agentRun.length) throw new Error('agentRun must be a command line as a list')
    else next.agentRun = fields.agentRun
  }
  if (fields.every !== undefined) {
    if (!fields.every || fields.every === 'once') delete next.every
    else if (!EVERY.includes(fields.every)) throw new Error('every must be one of once, ' + EVERY.join(', '))
    else next.every = fields.every
  }
  if (fields.at !== undefined) {
    next.at = timeOf(fields.at, now)
    if (next.at === null) throw new Error('at must be a time, like "09:00" or "2026-12-17 09:00"')
  }
  for (const key of ['silent', 'notify', 'browser', 'keepOpen', 'paused']) if (fields[key] !== undefined) next[key] = fields[key] === true || fields[key] === 'true'
  if (!next.prompt) throw new Error('an automation needs a prompt')
  if (!next.cwd) throw new Error('an automation needs a folder (cwd)')
  next.title ||= next.prompt.split(/\r?\n/)[0].slice(0, 60)
  return next
}

export function newAutomation(db, fields, now = Date.now()) {
  const item = checked({ silent: false, notify: true, browser: false, keepOpen: false, paused: false, createdAt: now }, fields, now)
  if (!item.at) throw new Error('an automation needs when: --at "09:00" or --at "2026-12-17 09:00"')
  item.id = nextId(db)
  write(db, 'automations', AUTOMATION, item)
  return item
}

export function editAutomation(db, id, fields, now = Date.now()) {
  const was = one(db, 'automations', AUTOMATION, id)
  const item = checked(was, fields, now)
  // Back from a pause: the times that passed meanwhile are skipped.
  if (was.paused && !item.paused && item.at <= now && item.every) item.at = nextRun(item.at, item.every, now)
  write(db, 'automations', AUTOMATION, item)
  return item
}

export function deleteAutomation(db, id) {
  const item = one(db, 'automations', AUTOMATION, id)
  db.prepare('DELETE FROM automations WHERE id = ?').run(Number(item.id))
  return item
}

// Take an automation to run now, in one write, so two that look at once start it once. `force`: the
// person asked, whatever its time is. Returns { run, automation, prompt }; { skipped: run } when the run
// before is still open (that time is given up); { wait: true } while another run has the browser.
export function startRun(db, id, { force = false, now = Date.now() } = {}) {
  const item = one(db, 'automations', AUTOMATION, id)
  if (!force && (item.paused || !item.at || item.at > now)) throw new Error('#' + item.id + ' is not due')
  const open = listRuns(db).filter((r) => r.outcome === 'running' || (r.outcome === 'need' && !r.reviewedAt))
  const before = open.find((r) => r.automationId === item.id)
  if (force && before?.outcome === 'running') throw new Error('#' + item.id + ' is running already')
  if (item.browser && !before) {
    const browsers = new Set(listAutomations(db).filter((a) => a.browser).map((a) => a.id))
    if (open.some((r) => r.outcome === 'running' && browsers.has(r.automationId))) {
      if (force) throw new Error('another automation is using Zen')
      return { wait: true }
    }
  }
  const run = { id: nextId(db), automationId: item.id, dueAt: force ? now : item.at, startedAt: now, outcome: 'running', declared: false, silent: item.silent, notify: item.notify }
  if (!force) {
    if (item.every) item.at = nextRun(item.at, item.every, now)
    else delete item.at
    write(db, 'automations', AUTOMATION, item)
  }
  if (before && !force) {
    Object.assign(run, { outcome: 'skipped', endedAt: now, note: before.outcome === 'need' ? 'The run before still waits for you.' : 'The run before was still going.' })
    write(db, 'runs', RUN, run)
    return { skipped: run, automation: item }
  }
  if ((item.agent ?? 'claude') === 'claude') run.sessionId = randomUUID()
  // Another agent says nothing when it ends: its run only records that it started.
  else Object.assign(run, { outcome: 'done', endedAt: now, note: 'Only Claude\'s answers are kept: read this one in its tab.' })
  write(db, 'runs', RUN, run)
  db.prepare('DELETE FROM runs WHERE started_at < ? AND (reviewed_at IS NOT NULL OR outcome = ?)').run(now - KEEP, 'skipped')
  return { run, automation: item, prompt: promptFor(item) }
}

export function changeRun(db, id, change) {
  const run = { ...loadRun(db, id), ...change }
  for (const key of Object.keys(run)) if (run[key] === null) delete run[key]
  write(db, 'runs', RUN, run)
  return run
}

export function failRun(db, id, note, now = Date.now()) {
  return changeRun(db, id, { outcome: 'failed', endedAt: now, declared: true, note })
}

// The run a session works on, until the person reviews it.
export function runOf(db, sessionId) {
  const row = db.prepare('SELECT * FROM runs WHERE session_id = ? AND reviewed_at IS NULL').get(sessionId)
  return row ? read(RUN, row) : null
}

// What a hook of the run's session says of it: a prompt puts it to work, the end of a turn brings its
// answer, and a session that ends with no answer failed.
export function runEvent(db, run, event, message, now = Date.now()) {
  if (event === 'UserPromptSubmit') return run.outcome === 'running' ? run : changeRun(db, run.id, { outcome: 'running', endedAt: null })
  if (event === 'Stop') return changeRun(db, run.id, { ...readAnswer(message), endedAt: now, note: null })
  if (event === 'SessionEnd' && run.outcome === 'running') return failRun(db, run.id, 'Its session closed before it finished.', now)
  return run
}

// ---------- what the view reads ----------

// Every automation and run. A run knows whether it waits for the person, whether its session is open
// (`open`), and whether it is lost: running, with no session to finish it.
export function automationsView(db, running, terminalOf, now = Date.now()) {
  return {
    now,
    automations: listAutomations(db),
    runs: listRuns(db).map((r) => {
      const open = Boolean(r.sessionId && running.has(r.sessionId))
      return { ...r, waits: waits(r), open, terminal: open ? terminalOf(r.sessionId) ?? null : null, lost: r.outcome === 'running' && !open && now - r.startedAt > LOST_AFTER }
    }),
  }
}
