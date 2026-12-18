// The store: one SQLite database, <root>/board.db (root: ~/.agent-board), shared by every session's
// hooks and commands and read by herdr's mods. Every write runs in a BEGIN IMMEDIATE transaction, so
// concurrent writers apply one after another; a writer that finds the database busy waits up to 5 s.
// The journal is SQLite's rollback journal, not WAL: a WAL reader changes board.db-shm on every read,
// and a herdr panel, which watches this folder, would refresh on the reads of its own refresh.
// Titles read from Claude's transcripts stay JSON files in cache/.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { stageOfItem } from './model.js'

export function rootDir() {
  return process.env.AGENT_BOARD_HOME || path.join(os.homedir(), '.agent-board')
}

export const cacheFile = (root, name) => path.join(root, 'cache', name + '.json')

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// Windows refuses a rename while another process (a reader, the antivirus) still holds the target
// open. Try again for a moment, then give up without leaving the temp file behind.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value))
  for (let wait = 10; ; wait *= 2) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (error) {
      if (!BUSY.has(error.code) || wait > 640) {
        fs.rmSync(tmp, { force: true })
        throw error
      }
      pause(wait)
    }
  }
}

// ---------- the database ----------

const SCHEMA = 10
// Tasks, requests and steps. Every id is a number from meta's next_id, so a number names one thing.
const WORK = `
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, detail TEXT,
  stage TEXT NOT NULL, stage_at INTEGER, done_at INTEGER, created_at INTEGER NOT NULL,
  origin_session TEXT, origin_cwd TEXT NOT NULL, origin_home TEXT, origin_name TEXT,
  session_id TEXT, session_cwd TEXT, session_at INTEGER,
  repo TEXT, branch TEXT, base TEXT, base_sha TEXT, web TEXT,
  issue INTEGER, pr_number INTEGER, pr_url TEXT, pr_state TEXT, pause_reason TEXT, pause_at INTEGER, start_on TEXT, mirrored TEXT,
  issue_state TEXT, discard_reason TEXT
);
CREATE INDEX tasks_session ON tasks (session_id);
CREATE TABLE task_events (
  task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  at INTEGER NOT NULL, from_stage TEXT, to_stage TEXT NOT NULL, by TEXT NOT NULL
);
CREATE INDEX task_events_task ON task_events (task_id, at);
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  goal TEXT NOT NULL, created_at INTEGER NOT NULL,
  task_id INTEGER REFERENCES tasks (id) ON DELETE SET NULL
);
CREATE INDEX requests_session ON requests (session_id);
CREATE INDEX requests_task ON requests (task_id);
CREATE TABLE steps (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  title TEXT NOT NULL, status TEXT NOT NULL, phase TEXT, detail TEXT, note TEXT,
  started_at INTEGER, ended_at INTEGER, ops TEXT NOT NULL, git TEXT, position INTEGER NOT NULL
);
CREATE INDEX steps_session ON steps (session_id, position);
CREATE INDEX steps_request ON steps (request_id);
`
// The automations and their runs (lib/automations.js).
const AUTOMATION_TABLES = `
CREATE TABLE automations (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL, cwd TEXT NOT NULL, at INTEGER, every TEXT,
  agent TEXT, agent_run TEXT, model TEXT, silent INTEGER NOT NULL DEFAULT 0, notify INTEGER NOT NULL DEFAULT 1, browser INTEGER NOT NULL DEFAULT 0,
  keep_open INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE runs (
  id INTEGER PRIMARY KEY, automation_id INTEGER NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT NOT NULL,
  declared INTEGER NOT NULL DEFAULT 0, silent INTEGER NOT NULL DEFAULT 0, notify INTEGER NOT NULL DEFAULT 1, reviewed_at INTEGER,
  session_id TEXT, tab TEXT, result TEXT, note TEXT
);
CREATE INDEX runs_automation ON runs (automation_id, started_at);
CREATE INDEX runs_session ON runs (session_id);
`
const WORK_INDEXES = ['tasks_session', 'task_events_task', 'requests_session', 'requests_task', 'steps_session', 'steps_request']
const DDL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, agent TEXT, terminal TEXT, cwd TEXT, transcript TEXT,
  activity TEXT, turn TEXT, updated_at INTEGER NOT NULL
);
${WORK}
${AUTOMATION_TABLES}
INSERT INTO meta (key, value) VALUES ('next_id', 1);
`

const connections = new Map()

// The store's database, made or brought to the current schema on first use. One connection per root.
export function openStore(root = rootDir()) {
  let db = connections.get(root)
  if (db) return db
  fs.mkdirSync(root, { recursive: true })
  db = new DatabaseSync(path.join(root, 'board.db'), { timeout: 5000 })
  if (schemaOf(db) < SCHEMA) setUp(db)
  connections.set(root, db)
  return db
}

const schemaOf = (db) => db.prepare('PRAGMA user_version').get().user_version

// Make the tables, or bring schema 1 to this one, once: the schema version is the flag, set in the same
// transaction, so a process that started at the same time waits for this one and then finds the work
// done, and a crash midway leaves nothing behind. Foreign keys are off meanwhile: dropping a table that
// was rebuilt would otherwise delete or empty the rows that point to it.
function setUp(db) {
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    writing(db, () => {
      const version = schemaOf(db)
      if (version >= SCHEMA) return
      if (version === 0) db.exec(DDL)
      else if (version === 1) numberTasks(db)
      else {
        if (version < 3) db.exec('ALTER TABLE tasks ADD COLUMN start_on TEXT')
        if (version === 4) db.exec('ALTER TABLE tasks RENAME COLUMN sync_status TO mirrored')
        else if (version < 4) db.exec('ALTER TABLE tasks ADD COLUMN mirrored TEXT')
        // Schema 6 scheduled tasks; automations took their place.
        if (version === 6) for (const column of ['schedule', 'run']) db.exec('ALTER TABLE tasks DROP COLUMN ' + column)
      }
      if (version > 0 && version < 7) db.exec(AUTOMATION_TABLES)
      if (version > 1 && version < 9) for (const column of ['issue_state', 'discard_reason']) db.exec('ALTER TABLE tasks ADD COLUMN ' + column + ' TEXT')
      if (version === 7) for (const table of ['automations', 'runs']) db.exec('ALTER TABLE ' + table + ' ADD COLUMN notify INTEGER NOT NULL DEFAULT 1')
      if (version >= 7 && version < 10) db.exec('ALTER TABLE automations ADD COLUMN keep_open INTEGER NOT NULL DEFAULT 0')
      // The tasks from before the mirror stand where they are: only a later move goes to GitHub.
      if (version > 0 && version < 5) db.exec('UPDATE tasks SET mirrored = stage')
      db.exec('PRAGMA user_version = ' + SCHEMA)
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

// Schema 1 to 2. Tasks had ids of their own (P and four base-36 characters): each takes the next number
// of the shared sequence, in the order the tasks were made, and the rows and step notes that name it
// follow. Requests and steps drop the ids they had in the JSON store before schema 1.
function numberTasks(db) {
  const tables = ['tasks', 'task_events', 'requests', 'steps']
  for (const index of WORK_INDEXES) db.exec('DROP INDEX ' + index)
  for (const table of tables) db.exec('ALTER TABLE ' + table + ' RENAME TO old_' + table)
  db.exec(WORK)
  db.exec('CREATE TEMP TABLE task_numbers (old TEXT PRIMARY KEY, new INTEGER NOT NULL)')
  const number = db.prepare('INSERT INTO task_numbers (old, new) VALUES (?, ?)')
  for (const { id } of db.prepare('SELECT id FROM old_tasks ORDER BY created_at, id').all()) number.run(id, Number(nextId(db)))
  // Schema 2's columns: the others came later.
  const taskColumns = TASK.slice(1).map(([column]) => column).filter((column) => !['start_on', 'mirrored', 'issue_state', 'discard_reason'].includes(column)).join(', ')
  db.exec('INSERT INTO tasks (id, ' + taskColumns + ') SELECT n.new, ' + taskColumns + ' FROM old_tasks t JOIN task_numbers n ON n.old = t.id')
  db.exec('INSERT INTO task_events (task_id, at, from_stage, to_stage, by) SELECT n.new, e.at, e.from_stage, e.to_stage, e.by FROM old_task_events e JOIN task_numbers n ON n.old = e.task_id ORDER BY e.rowid')
  db.exec('INSERT INTO requests (id, session_id, goal, created_at, task_id) SELECT r.id, r.session_id, r.goal, r.created_at, n.new FROM old_requests r LEFT JOIN task_numbers n ON n.old = r.task_id')
  const stepColumns = [...STEP.map(([column]) => column), 'session_id', 'position'].join(', ')
  db.exec('INSERT INTO steps (' + stepColumns + ') SELECT ' + stepColumns + ' FROM old_steps')
  db.exec("UPDATE steps SET note = (SELECT 'from pending #' || n.new FROM task_numbers n WHERE 'from pending ' || n.old = steps.note) WHERE note IN (SELECT 'from pending ' || old FROM task_numbers)")
  for (const table of tables) db.exec('DROP TABLE old_' + table)
  db.exec('DROP TABLE temp.task_numbers')
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('numbering the tasks left a row pointing nowhere')
}

// Run `fn` in a write transaction: all of it or, when it throws, none of it.
export function writing(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

// A new step, group or task id: one sequence for all, so a number names one thing.
export function nextId(db) {
  return String(db.prepare("UPDATE meta SET value = value + 1 WHERE key = 'next_id' RETURNING value - 1 AS id").get().id)
}

// ---------- rows and objects ----------

// Each table's columns, with the field of the object each one holds (a dotted path for a nested one)
// and how: 'json' columns hold JSON text, 'id' columns a number that objects carry as a digit string.
// A null column is a field the object doesn't have.
const SESSION = [['id', 'sessionId'], ['agent'], ['terminal'], ['cwd'], ['transcript'], ['activity', 'activity', 'json'], ['turn', 'turn', 'json'], ['updated_at', 'updatedAt']]
const REQUEST = [['id', 'id', 'id'], ['goal'], ['created_at', 'createdAt'], ['task_id', 'taskId', 'id']]
const STEP = [
  ['id', 'id', 'id'], ['request_id', 'group', 'id'], ['title'], ['status'], ['phase'], ['detail'], ['note'],
  ['started_at', 'startedAt'], ['ended_at', 'endedAt'], ['ops', 'ops', 'json'], ['git', 'git', 'json'],
]
const TASK = [
  ['id', 'id', 'id'], ['title'], ['detail'], ['stage'], ['stage_at', 'stageAt'], ['done_at', 'doneAt'], ['created_at', 'createdAt'],
  ['origin_session', 'origin.sessionId'], ['origin_cwd', 'origin.cwd'], ['origin_home', 'origin.home'], ['origin_name', 'origin.name'],
  ['session_id', 'session.id'], ['session_cwd', 'session.cwd'], ['session_at', 'session.at'],
  ['repo'], ['branch'], ['base'], ['base_sha', 'baseSha'], ['web'], ['issue', 'issue.number'],
  ['pr_number', 'pr.number'], ['pr_url', 'pr.url'], ['pr_state', 'pr.state'], ['pause_reason', 'pause.reason'], ['pause_at', 'pause.at'],
  ['start_on', 'startOn'], ['mirrored'], ['issue_state', 'issue.state'], ['discard_reason', 'discard.reason'],
]

function fromRow(columns, row) {
  const out = {}
  for (const [column, field = column, kind] of columns) {
    const value = row[column]
    if (value === null || value === undefined) continue
    const keys = field.split('.')
    let at = out
    for (const key of keys.slice(0, -1)) at = at[key] ??= {}
    at[keys.at(-1)] = kind === 'json' ? JSON.parse(value) : kind === 'id' ? String(value) : value
  }
  return out
}

function toRow(columns, object) {
  return columns.map(([column, field = column, kind]) => {
    const value = field.split('.').reduce((at, key) => at?.[key], object)
    if (value === undefined || value === null) return null
    return kind === 'json' ? JSON.stringify(value) : kind === 'id' ? Number(value) : value
  })
}

// Insert a row, or change every given column of the row with its id.
function upsert(db, table, columns, values) {
  const names = columns.map(([column]) => column)
  const set = names.filter((n) => n !== 'id').map((n) => n + ' = excluded.' + n).join(', ')
  db.prepare('INSERT INTO ' + table + ' (' + names.join(', ') + ') VALUES (' + names.map(() => '?').join(', ') + ') ON CONFLICT (id) DO UPDATE SET ' + set)
    .run(...values)
}

// ---------- sessions and their boards ----------

// A session as the board's JSON has always given it: agent, terminal and activity are there, null when unknown.
const sessionOf = (row) => ({ agent: null, terminal: null, activity: null, ...fromRow(SESSION, row) })

export function loadSession(db, sessionId) {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId)
  return row ? sessionOf(row) : null
}

export function saveSession(db, session) {
  upsert(db, 'sessions', SESSION, toRow(SESSION, session))
}

// A session with its board: { ...session, goal, groups, tasks }, or null for a session never seen.
export function loadBoard(db, sessionId) {
  const session = loadSession(db, sessionId)
  if (!session) return null
  const groups = db.prepare('SELECT * FROM requests WHERE session_id = ? ORDER BY id').all(sessionId).map((r) => fromRow(REQUEST, r))
  const tasks = db.prepare('SELECT * FROM steps WHERE session_id = ? ORDER BY position').all(sessionId).map((r) => fromRow(STEP, r))
  return { ...session, goal: groups.at(-1)?.goal ?? '', groups, tasks }
}

// Write what changed between two states of a session's board: its row, and only the groups and
// steps that differ (a step's place in the list counts), so a hook's small change stays small.
export function saveBoard(db, before, after) {
  saveSession(db, after)
  const groupsWere = new Map((before?.groups ?? []).map((g) => [g.id, JSON.stringify(g)]))
  for (const g of after.groups) {
    if (groupsWere.get(g.id) !== JSON.stringify(g)) upsert(db, 'requests', [...REQUEST, ['session_id']], [...toRow(REQUEST, g), after.sessionId])
  }
  const stepsWere = new Map((before?.tasks ?? []).map((t, i) => [t.id, JSON.stringify([t, i])]))
  after.tasks.forEach((t, i) => {
    if (stepsWere.get(t.id) !== JSON.stringify([t, i])) upsert(db, 'steps', [...STEP, ['session_id'], ['position']], [...toRow(STEP, t), after.sessionId, i])
  })
  const kept = new Set(after.tasks.map((t) => t.id))
  for (const id of stepsWere.keys()) if (!kept.has(id)) db.prepare('DELETE FROM steps WHERE id = ?').run(Number(id))
}

// Every session, each with its current goal.
export function listSessions(db) {
  return db.prepare('SELECT s.*, (SELECT goal FROM requests r WHERE r.session_id = s.id ORDER BY r.id DESC LIMIT 1) AS goal FROM sessions s').all()
    .map((row) => ({ ...sessionOf(row), goal: row.goal ?? '' }))
}

export function deleteBoard(db, sessionId) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
}

export function loadStep(db, id) {
  const row = db.prepare('SELECT * FROM steps WHERE id = ?').get(Number(id))
  return row ? fromRow(STEP, row) : null
}

// The session's step in progress (the first one on its board), or null.
export function activeStep(db, sessionId) {
  const row = db.prepare("SELECT * FROM steps WHERE session_id = ? AND status = 'in_progress' ORDER BY position LIMIT 1").get(sessionId)
  return row ? fromRow(STEP, row) : null
}

// Write a step's tool calls and git numbers, the parts that change while it runs.
export function saveStepLog(db, step) {
  db.prepare('UPDATE steps SET ops = ?, git = ? WHERE id = ?').run(JSON.stringify(step.ops ?? []), step.git ? JSON.stringify(step.git) : null, Number(step.id))
}

// { done, total } steps per session, or per task (over the groups that work for it).
const COUNTS = {
  session: "SELECT session_id AS id, count(*) AS total, sum(status = 'done') AS done FROM steps GROUP BY session_id",
  task: "SELECT r.task_id AS id, count(*) AS total, sum(s.status = 'done') AS done FROM steps s JOIN requests r ON r.id = s.request_id WHERE r.task_id IS NOT NULL GROUP BY r.task_id",
}
export function stepCounts(db, per) {
  return new Map(db.prepare(COUNTS[per]).all().map((r) => [String(r.id), { done: r.done, total: r.total }]))
}

// ---------- tasks ----------

// Every task, or those a session took.
export function listTasks(db, sessionId = null) {
  const rows = sessionId === null ? db.prepare('SELECT * FROM tasks').all() : db.prepare('SELECT * FROM tasks WHERE session_id = ?').all(sessionId)
  return rows.map((row) => fromRow(TASK, row))
}

export function loadTask(db, id) {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id))
  return row ? fromRow(TASK, row) : null
}

// Write a task. A stage it wasn't in adds a row to its history, with who moved it (`by`: cli, hook,
// refresh): every caller saves through here, so no stage change goes unrecorded.
export function saveTask(db, item, by) {
  const stage = stageOfItem(item)
  const was = db.prepare('SELECT stage FROM tasks WHERE id = ?').get(Number(item.id))?.stage ?? null
  upsert(db, 'tasks', TASK, toRow(TASK, { ...item, stage }))
  if (stage === was) return
  db.prepare('INSERT INTO task_events (task_id, at, from_stage, to_stage, by) VALUES (?, ?, ?, ?, ?)')
    .run(Number(item.id), item.stageAt ?? item.createdAt, was, stage, by)
}

// Its history goes with it, and the requests that worked for it keep no task (the tables' foreign keys).
export function deleteTask(db, id) {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(Number(id))
}

// A task's stage changes, oldest first: [{ at, from, to, by }], `from` null when it was made.
export function taskHistory(db, id) {
  return db.prepare('SELECT at, from_stage AS "from", to_stage AS "to", by FROM task_events WHERE task_id = ? ORDER BY at, rowid').all(Number(id)).map((r) => ({ ...r }))
}

// Delete the sessions untouched since `before` (with their boards) and the tasks that ended (done or discarded) before it.
// Reads first, so a reader with nothing to delete writes nothing.
export function prune(db, before) {
  const old = db.prepare('SELECT EXISTS (SELECT 1 FROM sessions WHERE updated_at < ?) OR EXISTS (SELECT 1 FROM tasks WHERE done_at < ?) AS old').get(before, before).old
  if (!old) return
  writing(db, () => {
    db.prepare('DELETE FROM sessions WHERE updated_at < ?').run(before)
    db.prepare('DELETE FROM tasks WHERE done_at < ?').run(before)
  })
}
