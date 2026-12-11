// Claude Code's sessions of a folder: running ones from ~/.claude/sessions/<pid>.json, all of them from the
// transcripts in ~/.claude/projects/<folder>/. Titles come from an incremental scan cached by file size,
// so a big transcript is read once and then only its new bytes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseTitles, projectDirName, sessionName } from './model.js'
import { readJson, writeJson } from './store.js'

const CHUNK = 4 * 1024 * 1024

export function claudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

// Running Claude Code sessions, by session id.
export function runningSessions(dir = claudeDir()) {
  const out = new Map()
  let names = []
  try {
    names = fs.readdirSync(path.join(dir, 'sessions'))
  } catch {
    return out
  }
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const info = readJson(path.join(dir, 'sessions', name))
    if (info?.sessionId) out.set(info.sessionId, info)
  }
  return out
}

export function transcriptDir(cwd, dir = claudeDir()) {
  return path.join(dir, 'projects', projectDirName(cwd))
}

// Read the part of a transcript not read yet. Updates `known` ({ size, scanned, found }) in place.
function scan(file, size, known) {
  if (known.scanned > size) Object.assign(known, { scanned: 0, found: {} })
  if (known.scanned === size) return
  const fd = fs.openSync(file, 'r')
  try {
    while (known.scanned < size) {
      const length = Math.min(CHUNK, size - known.scanned)
      const buffer = Buffer.alloc(length)
      const read = fs.readSync(fd, buffer, 0, length, known.scanned)
      // Stop at the last full line, so a line cut by the chunk is read whole next time.
      const end = known.scanned + read >= size ? read : buffer.lastIndexOf(0x0a, read - 1) + 1
      if (end <= 0) {
        known.scanned += read // one line longer than a chunk: skip it, it holds no title
        continue
      }
      known.found = parseTitles(buffer.subarray(0, end).toString('utf8'), known.found)
      known.scanned += end
    }
    known.size = size
  } finally {
    fs.closeSync(fd)
  }
}

// The sessions opened from `cwd`: this one, then open ones, then closed ones, each by start date, newest first.
// Leaves out `claude -p` runs and sessions with no prompt, unless they run now.
export function sessionsHere(cwd, { selfId = null, records = [], cache = null, dir = claudeDir() } = {}) {
  const folder = transcriptDir(cwd, dir)
  const running = runningSessions(dir)
  const known = (cache && readJson(cache)) || {}
  const before = JSON.stringify(known)
  let entries = []
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.jsonl'))
  } catch {
    entries = []
  }
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  const list = []
  for (const entry of entries) {
    const id = entry.name.slice(0, -'.jsonl'.length)
    const file = path.join(folder, entry.name)
    const stat = fs.statSync(file)
    known[id] = known[id] ?? { size: 0, scanned: 0, found: {} }
    try {
      scan(file, stat.size, known[id])
    } catch {}
    const found = known[id].found
    const run = running.get(id) ?? null
    const isOther = id !== selfId && !run
    if (isOther && (found.entrypoint === 'sdk-cli' || !found.hasPrompt)) continue
    list.push({
      id,
      name: sessionName(found, run, byId.get(id), id),
      startedAt: found.startedAt ?? stat.mtimeMs,
      mtimeMs: stat.mtimeMs,
      running: run ? { pid: run.pid, status: run.status } : null,
    })
  }
  for (const id of Object.keys(known)) if (!entries.some((e) => e.name === id + '.jsonl')) delete known[id]
  // The cache only saves rescanning: write it when it changed, and never fail a read over it.
  if (cache && JSON.stringify(known) !== before) {
    try {
      writeJson(cache, known)
    } catch {}
  }
  // This session, then the other open ones, then the closed ones; each group by start date, newest first.
  const rank = (s) => (s.id === selfId ? 0 : s.running ? 1 : 2)
  return list.sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt)
}

// Delete a closed session's transcript and its folder (subagents, tool results).
export function deleteSession(cwd, id, dir = claudeDir()) {
  if (runningSessions(dir).has(id)) throw new Error('the session ' + id + ' is running')
  const folder = transcriptDir(cwd, dir)
  fs.rmSync(path.join(folder, id + '.jsonl'), { force: true })
  fs.rmSync(path.join(folder, id), { recursive: true, force: true })
}
