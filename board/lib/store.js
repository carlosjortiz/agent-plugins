// The store: one SQLite database, <root>/board.db (root: ~/.agent-board), shared by every session's
// hooks and commands and read by herdr's mods. Every write runs in a BEGIN IMMEDIATE transaction, so
// concurrent writers apply one after another; a writer that finds the database busy waits up to 5 s.
// The journal is SQLite's rollback journal, not WAL: a WAL reader changes board.db-shm on every read,
// and herdr's Tasks tab, which watches this folder, would refresh on the reads of its own refresh.
// Titles read from Claude's transcripts stay JSON files in cache/.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fromJson } from './migrate.js'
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

const SCHEMA = 1
const DDL = `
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
INSERT INTO meta (key, value) VALUES ('next_id', 1);
`

const connections = new Map()

// The store's database, made and filled from the JSON store on first use. One connection per root.
export function openStore(root = rootDir()) {
  let db = connections.get(root)
  if (db) return db
  fs.mkdirSync(root, { recursive: true })
  db = new DatabaseSync(path.join(root, 'board.db'), { timeout: 5000 })
  if (schemaOf(db) < SCHEMA) setUp(db, root)
  connections.set(root, db)
  return db
}

const schemaOf = (db) => db.prepare('PRAGMA user_version').get().user_version

// Make the tables and import the JSON store, once: the schema version is the flag, set in the same
// transaction, so a process that started at the same time waits for this one and then finds the work
// done, and a crash midway leaves nothing behind. The JSON folders stay, renamed, as a backup.
function setUp(db, root) {
  const folders = ['boards', 'pending'].map((name) => path.join(root, name))
  let imported = false
  writing(db, () => {
    if (schemaOf(db) >= SCHEMA) return
    db.exec(DDL)
    if (folders.some((dir) => fs.existsSync(dir))) {
      const items = listJson(folders[1]).map(([, item]) => item).filter((it) => typeof it.id === 'string' && it.origin?.cwd)
      const boards = listJson(folders[0]).map(([name, board]) => ({ ...board, sessionId: board.sessionId || name }))
      const migrated = fromJson(boards, items, () => nextId(db))
      for (const item of migrated.items) saveTask(db, item, 'migrate')
      for (const board of migrated.boards) saveBoard(db, null, board)
      imported = true
    }
    db.exec('PRAGMA user_version = ' + SCHEMA)
  })
  if (!imported) return
  for (const dir of folders) {
    try {
      fs.renameSync(dir, dir + '.migrated')
    } catch {} // the import is done either way; the folder only stays under its old name
  }
}

// [file name without .json, its JSON] for each readable .json file in `dir`.
function listJson(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  return names.map((n) => [n.slice(0, -'.json'.length), readJson(path.join(dir, n))]).filter(([, value]) => value && typeof value === 'object')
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

// A new step or group id: one sequence for both, so a number names one thing.
export function nextId(db) {
  return String(db.prepare("UPDATE meta SET value = value + 1 WHERE key = 'next_id' RETURNING value - 1 AS id").get().id)
}

// ---------- rows and objects ----------

// Each table's columns, with the field of the object each one holds (a dotted path for a nested one)
// and how: 'json' columns hold JSON text, 'id' columns a number that objects carry as a digit string.
// A null column is a field the object doesn't have.
const SESSION = [['id', 'sessionId'], ['agent'], ['terminal'], ['cwd'], ['transcript'], ['activity', 'activity', 'json'], ['turn', 'turn', 'json'], ['updated_at', 'updatedAt']]
const REQUEST = [['id', 'id', 'id'], ['goal'], ['created_at', 'createdAt'], ['task_id', 'taskId'], ['legacy_id', 'legacyId']]
const STEP = [
  ['id', 'id', 'id'], ['request_id', 'group', 'id'], ['title'], ['status'], ['phase'], ['detail'], ['note'],
  ['started_at', 'startedAt'], ['ended_at', 'endedAt'], ['ops', 'ops', 'json'], ['git', 'git', 'json'], ['legacy_id', 'legacyId'],
]
const TASK = [
  ['id'], ['title'], ['detail'], ['stage'], ['stage_at', 'stageAt'], ['done_at', 'doneAt'], ['created_at', 'createdAt'],
  ['origin_session', 'origin.sessionId'], ['origin_cwd', 'origin.cwd'], ['origin_home', 'origin.home'], ['origin_name', 'origin.name'],
  ['session_id', 'session.id'], ['session_cwd', 'session.cwd'], ['session_at', 'session.at'],
  ['repo'], ['branch'], ['base'], ['base_sha', 'baseSha'], ['web'], ['issue', 'issue.number'],
  ['pr_number', 'pr.number'], ['pr_url', 'pr.url'], ['pr_state', 'pr.state'], ['pause_reason', 'pause.reason'], ['pause_at', 'pause.at'],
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
  return new Map(db.prepare(COUNTS[per]).all().map((r) => [r.id, { done: r.done, total: r.total }]))
}

// ---------- tasks ----------

// Every task, or those a session took.
export function listTasks(db, sessionId = null) {
  const rows = sessionId === null ? db.prepare('SELECT * FROM tasks').all() : db.prepare('SELECT * FROM tasks WHERE session_id = ?').all(sessionId)
  return rows.map((row) => fromRow(TASK, row))
}

export function loadTask(db, id) {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
  return row ? fromRow(TASK, row) : null
}

// Write a task. A stage it wasn't in adds a row to its history, with who moved it (`by`: cli, hook,
// refresh): every caller saves through here, so no stage change goes unrecorded.
export function saveTask(db, item, by) {
  const stage = stageOfItem(item)
  const was = db.prepare('SELECT stage FROM tasks WHERE id = ?').get(item.id)?.stage ?? null
  upsert(db, 'tasks', TASK, toRow(TASK, { ...item, stage }))
  if (stage === was) return
  db.prepare('INSERT INTO task_events (task_id, at, from_stage, to_stage, by) VALUES (?, ?, ?, ?, ?)')
    .run(item.id, item.stageAt ?? item.createdAt, was, stage, by)
}

// A task's stage changes, oldest first: [{ at, from, to, by }], `from` null when it was made.
export function taskHistory(db, id) {
  return db.prepare('SELECT at, from_stage AS "from", to_stage AS "to", by FROM task_events WHERE task_id = ? ORDER BY at, rowid').all(id).map((r) => ({ ...r }))
}

// Delete the sessions untouched since `before` (with their boards) and the tasks done before it.
// Reads first, so a reader with nothing to delete writes nothing.
export function prune(db, before) {
  const old = db.prepare('SELECT EXISTS (SELECT 1 FROM sessions WHERE updated_at < ?) OR EXISTS (SELECT 1 FROM tasks WHERE done_at < ?) AS old').get(before, before).old
  if (!old) return
  writing(db, () => {
    db.prepare('DELETE FROM sessions WHERE updated_at < ?').run(before)
    db.prepare('DELETE FROM tasks WHERE done_at < ?').run(before)
  })
}
