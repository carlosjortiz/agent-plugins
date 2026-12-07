// Pure logic of task-board: no mods API calls here, so tests can call every function directly.

export const STATUSES = ['pending', 'in_progress', 'done', 'blocked']
export const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
export const DAY = 24 * 60 * 60 * 1000

// ---------- the board Claude sends ----------

// Parse the tool input at the boundary. Returns { goal, tasks } without ops or times, or a string that says what is wrong.
export function parseBoard(input) {
  if (!input || !Array.isArray(input.tasks)) return 'tasks must be an array'
  const tasks = []
  for (const raw of input.tasks) {
    if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return 'every task needs a title'
    if (!STATUSES.includes(raw.status)) return 'status must be one of ' + STATUSES.join(', ')
    const task = { title: raw.title.trim(), status: raw.status }
    if (PHASES.includes(raw.phase)) task.phase = raw.phase
    for (const field of ['detail', 'note']) {
      if (typeof raw[field] === 'string' && raw[field].trim()) task[field] = raw[field].trim()
    }
    tasks.push(task)
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
  return { goal, tasks }
}

// Carry ops, times and git data from the previous tasks to the parsed ones, matched by title.
export function mergeTasks(prevTasks, parsedTasks, now) {
  const old = new Map((prevTasks ?? []).map((t) => [t.title, t]))
  return parsedTasks.map((t) => {
    const before = old.get(t.title)
    const task = { ...t, ops: before?.ops ?? [] }
    const startedAt = before?.startedAt ?? (t.status === 'in_progress' ? now : undefined)
    if (startedAt !== undefined) task.startedAt = startedAt
    if (t.status === 'done') task.endedAt = before?.status === 'done' && before.endedAt !== undefined ? before.endedAt : now
    // git last, where trackGit adds it on the first call, so a resent board gives the same record.
    if (before?.git) task.git = before.git
    return task
  })
}

export function summarize(tasks) {
  return tasks.filter((t) => t.status === 'done').length + '/' + tasks.length
}

export function formatMs(ms) {
  if (!(ms >= 0)) return ''
  if (ms < 1000) return ms + 'ms'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  return m < 60 ? m + 'm ' + (s % 60) + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
}

export function formatAge(ms) {
  if (ms < 60 * 1000) return 'now'
  if (ms < 60 * 60 * 1000) return Math.floor(ms / 60000) + 'm ago'
  if (ms < DAY) return Math.floor(ms / 3600000) + 'h ago'
  return Math.floor(ms / DAY) + 'd ago'
}

function baseName(path) {
  return typeof path === 'string' ? path.split(/[\\/]/).pop() : ''
}

export function clip(text, max) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

// Turn one tool call into a few words that say what Claude does.
export function describeCall(e) {
  switch (e.tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
      return 'editing ' + baseName(e.file_path)
    case 'NotebookEdit':
      return 'editing ' + baseName(e.notebook_path)
    case 'Read':
      return 'reading ' + baseName(e.file_path)
    case 'Grep':
    case 'Glob':
      return 'searching ' + clip(e.pattern, 30)
    case 'Bash':
    case 'PowerShell':
      return 'running ' + clip(e.description || e.command, 40)
    case 'Agent':
    case 'Task':
      return 'delegating: ' + clip(e.description, 40)
    case 'WebFetch':
    case 'WebSearch':
      return 'reading the web'
    case 'Skill':
      return 'loading skill ' + clip(e.skill, 30)
    case 'AskUserQuestion':
      return 'waiting for your answer'
    default:
      if (typeof e.tool === 'string' && e.tool.startsWith('mcp__')) return 'calling ' + e.tool.split('__').slice(1).join(' ')
      return 'using ' + e.tool
  }
}

// The file a tool call writes, or null.
export function writtenFile(e) {
  if (['Edit', 'MultiEdit', 'Write'].includes(e.tool)) return e.file_path ?? null
  if (e.tool === 'NotebookEdit') return e.notebook_path ?? null
  return null
}

// ---------- paths and levels ----------

// One spelling per folder: lowercase, backslashes, no trailing separator.
export function normPath(path) {
  return String(path ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

export function isUnder(path, root) {
  const p = normPath(path)
  const r = normPath(root)
  return r !== '' && (p === r || p.startsWith(r + '\\'))
}

export function parentDir(path) {
  const parts = String(path).replace(/[\\/]+$/, '').split(/[\\/]/)
  parts.pop()
  return parts.join('\\')
}

// The workspace whose root holds `cwd` (deepest root wins), from herdr's shared "workspaces".
export function workspaceOf(cwd, workspaces) {
  let best = null
  let depth = -1
  for (const w of workspaces ?? []) {
    for (const root of w.roots ?? []) {
      const r = normPath(root)
      if (isUnder(cwd, r) && r.length > depth) {
        best = w
        depth = r.length
      }
    }
  }
  return best
}

// Where a session stands, and the folders its "pending" box covers.
//   devspaceDir: the nearest folder named *-devspace (or one `isDevspace` says is one), or null
//   level: 'repo' inside <devspace>/repos/<name>, 'devspace' elsewhere in a devspace, else 'workspace'
//   scope: the roots whose sessions count: the repo, the devspace, the workspace roots, or the folder itself
export function locate(cwd, workspaces, devspaceDir) {
  const ws = workspaceOf(cwd, workspaces)
  if (devspaceDir) {
    const rest = normPath(cwd).slice(normPath(devspaceDir).length).split('\\').filter(Boolean)
    if (rest[0] === 'repos' && rest[1]) {
      const repo = normPath(devspaceDir) + '\\repos\\' + rest[1]
      return { level: 'repo', workspace: ws?.name ?? null, scope: [repo], node: repo }
    }
    return { level: 'devspace', workspace: ws?.name ?? null, scope: [normPath(devspaceDir)], node: normPath(devspaceDir) }
  }
  const roots = ws ? ws.roots.map(normPath) : [normPath(cwd)]
  return { level: 'workspace', workspace: ws?.name ?? null, scope: roots, node: normPath(cwd) }
}

// The folder names between `cwd` and its workspace root, deepest first: where to look for a devspace.
export function ancestorsUpTo(cwd, workspaces) {
  const ws = workspaceOf(cwd, workspaces)
  const stop = ws ? ws.roots.map(normPath).filter((r) => isUnder(cwd, r)).sort((a, b) => b.length - a.length)[0] : null
  const out = []
  let dir = String(cwd).replace(/[\\/]+$/, '')
  while (dir && (!stop || isUnder(dir, stop))) {
    out.push(dir)
    const up = parentDir(dir)
    if (!up || up === dir) break
    dir = up
  }
  return out
}

// Claude Code keeps a folder's transcripts in ~/.claude/projects/<name>, the folder with every other character as '-'.
export function projectDirName(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-')
}

// ---------- sessions ----------

// Read the newest titles from transcript lines. `prev` holds what an earlier read found.
export function parseTitles(text, prev = {}) {
  const out = { ...prev }
  for (const line of text.split('\n')) {
    if (line.includes('"type":"custom-title"')) {
      const m = /"customTitle":"((?:[^"\\]|\\.)*)"/.exec(line)
      if (m) out.custom = JSON.parse('"' + m[1] + '"')
    } else if (line.includes('"type":"ai-title"')) {
      const m = /"aiTitle":"((?:[^"\\]|\\.)*)"/.exec(line)
      if (m) out.ai = JSON.parse('"' + m[1] + '"')
    }
  }
  return out
}

export function sessionName(titles, running, record, id) {
  return titles?.custom || (running?.nameSource === 'user' ? running.name : null) || titles?.ai || record?.goal || running?.name || id.slice(0, 8)
}

// The tasks other sessions left open, inside `scope`, from sessions that no longer run. Newest session first.
export function pendingTasks(records, scope, selfId, runningIds, dismissed) {
  const out = []
  for (const r of records) {
    if (!r || r.sessionId === selfId || runningIds.has(r.sessionId) || !Array.isArray(r.tasks)) continue
    if (!scope.some((root) => isUnder(r.cwd, root))) continue
    const tasks = r.tasks.filter((t) => t.status !== 'done' && !dismissed.has(r.sessionId + '|' + t.title))
    if (tasks.length) out.push({ record: r, tasks })
  }
  return out.sort((a, b) => b.record.updatedAt - a.record.updatedAt)
}

// ---------- git per task ----------

// A snapshot of a working copy's changes: path → [added, removed, isUntracked].
export function snapshotOf(files) {
  const snap = {}
  for (const f of files ?? []) snap[f.path] = [f.added, f.removed, f.isUntracked]
  return snap
}

// What changed between a snapshot and now: files modified, files added, lines added and removed.
export function gitDelta(snap, files) {
  const now = snapshotOf(files)
  const stats = { modified: 0, added: 0, plus: 0, minus: 0 }
  for (const path of new Set([...Object.keys(snap), ...Object.keys(now)])) {
    const a = snap[path] ?? [0, 0, false]
    const b = now[path] ?? [0, 0, false]
    if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) continue
    if (!(path in snap) && b[2]) stats.added += 1
    else stats.modified += 1
    stats.plus += Math.max(0, b[0] - a[0])
    stats.minus += Math.max(0, b[1] - a[1])
  }
  return stats
}

export function addStats(a, b) {
  return { modified: a.modified + b.modified, added: a.added + b.added, plus: a.plus + b.plus, minus: a.minus + b.minus }
}

export function formatStats(s) {
  return s.modified + ' modified · ' + s.added + ' added · +' + s.plus + ' −' + s.minus
}
