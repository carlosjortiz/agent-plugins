// The sessions other coding agents opened from a folder, in the shape sessionsHere gives Claude's, plus
// `agent` (its herdr program key) and `resume` (the arguments that reopen it with that agent's CLI).
// Each agent keeps its own store: Codex one rollout file per session under dated folders, Copilot a folder
// per session with a workspace.yaml, pi one file per session in a folder named after the cwd.
// Files are read again only when their size changes (one cache per process: `board serve` keeps it).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normPath } from './model.js'

// Enough of a rollout to reach its first prompt: the session header before it holds long instructions.
const HEAD = 512 * 1024
const known = new Map()

const samePlace = (a, b) => normPath(String(a ?? '').replace(/^\\\\\?\\/, '')) === normPath(b)

function cached(file, read) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return null
  }
  const hit = known.get(file)
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.value
  let value = null
  try {
    value = read(file, stat)
  } catch {}
  known.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  return value
}

function head(file, bytes = HEAD) {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const read = fs.readSync(fd, buffer, 0, bytes, 0)
    return buffer.subarray(0, read).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function jsonLines(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {} // a line cut at the end of what was read
  }
  return out
}

const firstLine = (text) => String(text ?? '').trim().split('\n')[0].slice(0, 200)

function files(dir, match, depth = 0) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return depth > 0 ? files(full, match, depth - 1) : []
    return e.isFile() && match(e.name) ? [full] : []
  })
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

// ---------- Codex: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl ----------

export function codexDir() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
}

function readRollout(file, stat) {
  const lines = jsonLines(head(file))
  const meta = lines[0]?.type === 'session_meta' ? lines[0].payload : null
  if (!meta?.id) return null
  const asked = lines.find((l) => l.type === 'event_msg' && l.payload?.type === 'user_message')?.payload.message
  return { id: meta.id, cwd: meta.cwd, source: meta.source, asked, startedAt: Date.parse(meta.timestamp) || stat.mtimeMs }
}

// Leaves out `codex exec` runs and sub-agents (source is not a plain name) and sessions with no prompt.
export function codexSessions(cwd, dir = codexDir()) {
  return files(path.join(dir, 'sessions'), (n) => n.endsWith('.jsonl'), 3).flatMap((file) => {
    const s = cached(file, readRollout)
    if (!s || !samePlace(s.cwd, cwd) || typeof s.source !== 'string' || s.source === 'exec' || !s.asked) return []
    return [{ id: s.id, agent: 'codex', name: firstLine(s.asked), startedAt: s.startedAt, mtimeMs: known.get(file).mtimeMs, running: null, resume: ['resume', s.id] }]
  })
}

// ---------- Copilot: $COPILOT_HOME/session-state/<id>/workspace.yaml ----------

export function copilotDir() {
  return process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')
}

// workspace.yaml holds flat `key: value` lines; a value may be single-quoted with '' for a quote.
function readWorkspace(file) {
  const out = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([a-z_]+):\s?(.*)$/.exec(line)
    if (!m) continue
    const v = m[2].trim()
    out[m[1]] = /^'.*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : /^".*"$/.test(v) ? JSON.parse(v) : v
  }
  return out
}

// Copilot holds inuse.<pid>.lock in a session's folder while that process has it open.
function copilotRunning(folder) {
  let names = []
  try {
    names = fs.readdirSync(folder)
  } catch {}
  for (const n of names) {
    const m = /^inuse\.(\d+)\.lock$/.exec(n)
    if (m && pidAlive(Number(m[1]))) return { pid: Number(m[1]), status: null }
  }
  return null
}

export function copilotSessions(cwd, dir = copilotDir()) {
  const root = path.join(dir, 'session-state')
  let ids = []
  try {
    ids = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
  return ids.flatMap((id) => {
    const folder = path.join(root, id)
    const w = cached(path.join(folder, 'workspace.yaml'), readWorkspace)
    if (!w || !samePlace(w.cwd, cwd)) return []
    const startedAt = Date.parse(w.created_at) || known.get(path.join(folder, 'workspace.yaml')).mtimeMs
    return [{ id: w.id || id, agent: 'copilot', name: firstLine(w.name) || null, startedAt, mtimeMs: Date.parse(w.updated_at) || startedAt,
      running: copilotRunning(folder), resume: ['--resume=' + (w.id || id)] }]
  })
}

// ---------- pi: <agent dir>/sessions/--<cwd with / \ : as ->--/*.jsonl ----------

export function piSessionDir() {
  return process.env.PI_CODING_AGENT_SESSION_DIR || path.join(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'), 'sessions')
}

function readPi(file) {
  const lines = jsonLines(fs.readFileSync(file, 'utf8'))
  const header = lines[0]?.type === 'session' ? lines[0] : null
  if (!header?.id) return null
  let name = null
  let asked = null
  for (const l of lines) {
    if (l.type === 'session_info') name = l.name?.trim() || name
    if (!asked && l.type === 'message' && l.message?.role === 'user') {
      const c = l.message.content
      asked = typeof c === 'string' ? c : (Array.isArray(c) ? c.find((p) => p.type === 'text')?.text : null) ?? null
    }
  }
  return { id: header.id, cwd: header.cwd, name, asked, startedAt: Date.parse(header.timestamp) }
}

// Leaves out sessions with no prompt. pi names the folder from the cwd as typed: match it with any case.
export function piSessions(cwd, dir = piSessionDir()) {
  const want = `--${String(cwd).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`.toLowerCase()
  let folders = []
  try {
    folders = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.toLowerCase() === want)
  } catch {
    return []
  }
  return folders.flatMap((f) => files(path.join(dir, f.name), (n) => n.endsWith('.jsonl'))).flatMap((file) => {
    const s = cached(file, readPi)
    if (!s || !s.asked) return []
    const mtimeMs = known.get(file).mtimeMs
    return [{ id: s.id, agent: 'pi', name: s.name ?? firstLine(s.asked), startedAt: s.startedAt || mtimeMs, mtimeMs, running: null, resume: ['--session', s.id] }]
  })
}

// Every other agent's sessions of `cwd`. One agent's store failing leaves the others.
export function otherAgentSessions(cwd) {
  return [codexSessions, copilotSessions, piSessions].flatMap((read) => {
    try {
      return read(cwd)
    } catch {
      return []
    }
  })
}
