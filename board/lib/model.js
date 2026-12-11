// Pure logic of task-board: no mods API calls here, so tests can call every function directly.

// blocked: waits for a decision or for something outside. failed: ended without the result.
export const STATUSES = ['pending', 'in_progress', 'done', 'blocked', 'failed']
export const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
export const DAY = 24 * 60 * 60 * 1000

// ---------- the board: groups of tasks with stable ids, changed by small operations ----------
//   Board = { goal, nextGroup, groups: Group[], tasks: Task[] }
//   Group = { id: 'TA', goal, createdAt, nextTask }   one per request ('TA', 'TB' ... 'TZ', 'TAA'); the last one is the current group
//   Task  = { id: 'TA1', group: 'TA', title, status, phase?, detail?, note?, startedAt?, endedAt?, ops: Op[], git? }
//   A task's id is its group's id and its number in the group. Ids are never reused, so 'TB2'
//   names the same task for the whole session.
//   `goal` repeats the current group's goal, for readers that know only one goal.

export const OPS = ['add', 'update', 'remove', 'goal', 'list', 'defer', 'take', 'resolve']
const MARK = { pending: '○', in_progress: '◉', done: '✔', blocked: '⏸', failed: '✖' }
const GROUP_ID = /^T[A-Z]+$/

// The n-th group's id: 1 -> 'TA', 26 -> 'TZ', 27 -> 'TAA'.
export function groupId(n) {
  let letters = ''
  for (; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters
  return 'T' + letters
}

// 'TA' -> 1, 'TAA' -> 27: the inverse of groupId.
function groupNumber(id) {
  return [...id.slice(1)].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
}

// A group's next task id, counted in that group.
function nextTaskId(group) {
  return group.id + group.nextTask++
}

// Bring a stored board to the current shape. Tasks without ids get them. A board saved before
// groups gets one group with its goal and all its tasks. A board saved with numbered ids
// (G1, T7) gets letter ids: its groups in order, each one's tasks numbered from 1.
export function normalizeBoard(stored) {
  const tasks = (stored?.tasks ?? []).map((t) => ({ ops: [], ...t }))
  let groups = Array.isArray(stored?.groups) ? stored.groups.map((g) => ({ ...g })) : []
  if (!groups.length && (tasks.length || stored?.goal)) {
    groups = [{ id: groupId(1), goal: stored?.goal ?? '', createdAt: Math.min(...tasks.map((t) => t.startedAt ?? Infinity), stored?.updatedAt ?? Infinity, Date.now()) }]
  }
  const last = groups[groups.length - 1]
  for (const t of tasks) if (!t.group || !groups.some((g) => g.id === t.group)) t.group = last?.id
  if (groups.some((g) => !GROUP_ID.test(g.id))) {
    const renamed = new Map(groups.map((g, i) => [g.id, groupId(i + 1)]))
    for (const g of groups) {
      g.id = renamed.get(g.id)
      delete g.nextTask
    }
    for (const t of tasks) {
      t.group = renamed.get(t.group)
      delete t.id
    }
  }
  for (const g of groups) {
    const own = new RegExp('^' + g.id + '(\\d+)$')
    const mine = tasks.filter((t) => t.group === g.id)
    g.nextTask = Math.max(g.nextTask ?? 1, ...mine.map((t) => Number(own.exec(t.id ?? '')?.[1] ?? 0) + 1))
    for (const t of mine) if (!own.test(t.id ?? '')) t.id = nextTaskId(g)
  }
  const nextGroup = Math.max(stored?.nextGroup ?? 1, ...groups.map((g) => groupNumber(g.id) + 1))
  return { goal: last?.goal ?? '', nextGroup, groups, tasks }
}

export function currentGroup(board) {
  return board.groups[board.groups.length - 1] ?? null
}

// The current group in full; each earlier group in one line with its count of done tasks.
export function formatBoard(board) {
  const b = board.groups ? board : normalizeBoard(board)
  const taskLine = (t) => t.id + ' ' + MARK[t.status] + ' ' + t.title + (t.status === 'in_progress' && t.phase ? ' [' + t.phase + ']' : '')
  const current = currentGroup(b)
  const out = []
  for (const g of b.groups.slice(0, -1)) {
    const mine = b.tasks.filter((t) => t.group === g.id)
    out.push(g.id + ' ' + (g.goal || '(no goal)') + ' — ' + mine.filter((t) => t.status === 'done').length + '/' + mine.length + ' done')
  }
  if (current) {
    out.push((b.groups.length > 1 ? current.id + ' ' : '') + 'Goal: ' + (current.goal || '(none)'))
    const mine = b.tasks.filter((t) => t.group === current.id)
    out.push(...(mine.length ? mine.map(taskLine) : ['(no tasks)']))
  } else out.push('(no tasks)')
  return out.join('\n')
}

// ---------- pending: one global list of work put off for later ----------
//   Item = { id: 'P<4 chars>', title, detail?, createdAt, origin: { sessionId, cwd, home?, name } }
//   The origin is where the item was put off: the session to open for its context. `home` is the
//   place it belongs to when that is not `cwd`: the repository of a linked worktree, or a place set by hand.

export function formatPending(items) {
  if (!items.length) return 'Pending is empty here.'
  return items.map((it) => it.id + ' ' + it.title + (it.detail ? ' — ' + it.detail : '')).join('\n')
}

// The items that belong inside `scope`, newest first.
export function pendingInScope(items, scope) {
  return items.filter((it) => scope.some((root) => isUnder(it.origin?.home ?? it.origin?.cwd, root))).sort((a, b) => b.createdAt - a.createdAt)
}

// A new group at the end of the board: the current one from now on.
function openGroup(b, goal, now) {
  const group = { id: groupId(b.nextGroup), goal, createdAt: now, nextTask: 1 }
  b.groups.push(group)
  b.nextGroup += 1
  return group
}

// The current group, made (TA, no goal yet) when the board has none.
function ensureGroup(b, now) {
  return currentGroup(b) ?? openGroup(b, b.goal ?? '', now)
}

function setFields(task, op, now, moves) {
  for (const field of ['title', 'detail', 'note']) {
    if (op[field] === undefined) continue
    if (typeof op[field] !== 'string') return field + ' must be text'
    const text = op[field].trim()
    if (field === 'title' && !text) return 'title must not be empty'
    if (text) task[field] = text
    else delete task[field]
  }
  if (op.phase !== undefined) {
    if (!PHASES.includes(op.phase)) return 'phase must be one of ' + PHASES.join(', ')
    task.phase = op.phase
  }
  if (op.status !== undefined && op.status !== task.status) {
    if (!STATUSES.includes(op.status)) return 'status must be one of ' + STATUSES.join(', ')
    if (op.status === 'in_progress') {
      if (task.startedAt === undefined) task.startedAt = now
      moves.started.push(task)
    }
    if (op.status === 'done' || op.status === 'failed') {
      task.endedAt = now
      moves.finished.push(task)
    } else {
      delete task.endedAt
    }
    task.status = op.status
  }
  return null
}

// Apply a list of operations. All or nothing: one bad operation changes nothing.
// ctx: { pending: the items in scope, origin: this session ({ sessionId, cwd, name }), makeId: () => a new pending id }
// Returns { error } or { board, lines, started, finished, changed, pendingAdd, pendingRemove }.
export function applyOps(board, ops, now, ctx = {}) {
  if (!Array.isArray(ops) || !ops.length) return { error: 'ops must be a non-empty list' }
  const b = normalizeBoard(JSON.parse(JSON.stringify(board ?? {})))
  const pending = ctx.pending ?? []
  const moves = { started: [], finished: [] }
  const lines = []
  const pendingAdd = []
  const pendingRemove = []
  let changed = false
  const find = (id) => b.tasks.find((t) => t.id === String(id ?? '').toUpperCase())
  const findPending = (id) => pending.find((it) => it.id.toUpperCase() === String(id ?? '').toUpperCase() && !pendingRemove.includes(it.id))
  for (const [i, op] of ops.entries()) {
    const fail = (why) => ({ error: 'op ' + (i + 1) + ' (' + op?.op + '): ' + why })
    if (!op || !OPS.includes(op.op)) return fail('op must be one of ' + OPS.join(', '))
    if (op.op === 'add') {
      if (typeof op.title !== 'string' || !op.title.trim()) return fail('add needs a title')
      const same = b.tasks.find((t) => t.title === op.title.trim() && t.status !== 'done')
      if (same) {
        lines.push(same.id + ' already exists')
        continue
      }
      const group = op.group ? b.groups.find((g) => g.id === String(op.group).toUpperCase()) : ensureGroup(b, now)
      if (!group) return fail('no group ' + op.group)
      const task = { id: nextTaskId(group), group: group.id, title: op.title.trim(), status: 'pending', ops: [] }
      const why = setFields(task, { ...op, title: undefined }, now, moves)
      if (why) return fail(why)
      const at = op.before ? b.tasks.indexOf(find(op.before)) : -1
      if (op.before && at < 0) return fail('no task ' + op.before)
      b.tasks.splice(at < 0 ? b.tasks.length : at, 0, task)
      lines.push('added ' + task.id)
      changed = true
    } else if (op.op === 'update') {
      const task = find(op.id)
      if (!task) return fail('no task ' + op.id)
      const why = setFields(task, op, now, moves)
      if (why) return fail(why)
      lines.push('updated ' + task.id)
      changed = true
    } else if (op.op === 'remove') {
      const task = find(op.id)
      if (!task) return fail('no task ' + op.id)
      b.tasks.splice(b.tasks.indexOf(task), 1)
      lines.push('removed ' + task.id)
      changed = true
    } else if (op.op === 'goal') {
      // A new goal opens a new group, unless the current group has no task yet or `same` asks to rename it.
      if (typeof op.goal !== 'string') return fail('goal needs a goal')
      const current = currentGroup(b)
      const hasTasks = current && b.tasks.some((t) => t.group === current.id)
      if (current && (op.same || !hasTasks)) {
        current.goal = op.goal.trim()
        lines.push('goal set on ' + current.id)
      } else {
        lines.push('new group ' + openGroup(b, op.goal.trim(), now).id)
      }
      b.goal = currentGroup(b).goal
      changed = true
    } else if (op.op === 'list') {
      lines.push(op.scope === 'pending' ? formatPending(pending) : formatBoard(b))
    } else if (op.op === 'defer') {
      // Put work off: a task of this board (it leaves the board), or a new item from a title.
      const task = op.id ? find(op.id) : null
      if (op.id && !task) return fail('no task ' + op.id)
      const title = typeof op.title === 'string' && op.title.trim() ? op.title.trim() : task?.title
      if (!title) return fail('defer needs a title or the id of a task')
      const detail = typeof op.detail === 'string' && op.detail.trim() ? op.detail.trim() : task?.detail
      if (task) {
        b.tasks.splice(b.tasks.indexOf(task), 1)
        changed = true
      }
      const same = [...pending, ...pendingAdd].find((it) => it.title === title && it.origin?.sessionId === ctx.origin?.sessionId && !pendingRemove.includes(it.id))
      if (same) {
        lines.push(same.id + ' already pending')
        continue
      }
      const item = { id: ctx.makeId(), title, createdAt: now, origin: ctx.origin }
      if (detail) item.detail = detail
      pendingAdd.push(item)
      lines.push('deferred ' + (task ? task.id + ' ' : '') + 'as ' + item.id)
    } else if (op.op === 'take') {
      const item = findPending(op.id)
      if (!item) return fail('no pending item ' + op.id + '; list with scope pending')
      const group = ensureGroup(b, now)
      const task = { id: nextTaskId(group), group: group.id, title: item.title, status: 'pending', ops: [], note: 'from pending ' + item.id }
      if (item.detail) task.detail = item.detail
      b.tasks.push(task)
      pendingRemove.push(item.id)
      lines.push('took ' + item.id + ' as ' + task.id)
      changed = true
    } else if (op.op === 'resolve') {
      const item = findPending(op.id)
      if (!item) return fail('no pending item ' + op.id)
      pendingRemove.push(item.id)
      lines.push('resolved ' + item.id)
    }
  }
  return { board: b, lines, started: moves.started, finished: moves.finished, changed, pendingAdd, pendingRemove }
}

// The kanban column of a board's current group (its newest request), in column order.
export const STAGES = ['backlog', 'todo', 'progress', 'review', 'done']

// `turn` is the session's current request (the gate's record): open until the gate lets it end, and
// planned once the board changed for it.
//   progress: a request is being worked on with no plan yet, or its group has no tasks yet.
//   backlog: no request worked on yet. done: the last request ended with no tasks (it was answered).
//   Otherwise by the tasks: todo: every task still pending. review: a task in progress is being
//   reviewed. done: every task ended (done or failed). progress: anything else.
export function isFreshTurn(turn) {
  return Boolean(turn && !turn.ended && !turn.planned)
}

export function stageOf(board, turn = null) {
  if (isFreshTurn(turn)) return 'progress'
  const b = board.groups ? board : normalizeBoard(board)
  const group = currentGroup(b)
  const tasks = b.tasks.filter((t) => t.group === group?.id)
  if (!tasks.length) return !turn ? 'backlog' : turn.ended ? 'done' : 'progress'
  if (tasks.some((t) => t.status === 'in_progress' && t.phase === 'reviewing')) return 'review'
  if (tasks.every((t) => t.status === 'done' || t.status === 'failed')) return 'done'
  if (tasks.every((t) => t.status === 'pending')) return 'todo'
  return 'progress'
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
//   repo: the git working copy that holds `cwd`, or null; inside the workspace it is the space
export function locate(cwd, workspaces, devspaceDir, repo = null) {
  const ws = workspaceOf(cwd, workspaces)
  if (devspaceDir) {
    const rest = normPath(cwd).slice(normPath(devspaceDir).length).split('\\').filter(Boolean)
    if (rest[0] === 'repos' && rest[1]) {
      const repo = normPath(devspaceDir) + '\\repos\\' + rest[1]
      return { level: 'repo', workspace: ws?.name ?? null, scope: [repo], node: repo }
    }
    return { level: 'devspace', workspace: ws?.name ?? null, scope: [normPath(devspaceDir)], node: normPath(devspaceDir) }
  }
  const root = ws ? ws.roots.map(normPath).filter((r) => isUnder(cwd, r)).sort((a, b) => b.length - a.length)[0] : null
  if (!root || normPath(cwd) === root) {
    const roots = ws ? ws.roots.map(normPath) : [normPath(cwd)]
    return { level: 'workspace', workspace: ws?.name ?? null, scope: roots, node: normPath(cwd) }
  }
  // Any other folder of the workspace is a space of its own, with everything inside it: its git
  // repository (repos side by side in a plain folder stay apart), or else the first folder under the
  // workspace root (a tools folder).
  const space = repo && normPath(repo) !== root && isUnder(repo, root)
    ? normPath(repo)
    : root + '\\' + normPath(cwd).slice(root.length + 1).split('\\')[0]
  return { level: 'space', workspace: ws.name, scope: [space], node: space }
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

// Read what the session list needs from transcript lines: the titles (newest wins), the last prompt,
// how the session was started (`sdk-cli` for a `claude -p` run) and when (the first timestamp).
// `prev` holds what an earlier read of the same file found.
export function parseTitles(text, prev = {}) {
  const out = { ...prev }
  const field = (line, name) => {
    // A JSON string value: any character but a quote or a backslash, or a backslash and the next character.
    const m = new RegExp('"' + name + '":"((?:[^"\\\\]|\\\\.)*)"').exec(line)
    return m ? JSON.parse('"' + m[1] + '"') : undefined
  }
  for (const line of text.split('\n')) {
    if (out.startedAt === undefined) {
      const ts = field(line, 'timestamp')
      if (ts) out.startedAt = Date.parse(ts)
    }
    if (out.entrypoint === undefined) out.entrypoint = field(line, 'entrypoint')
    if (line.includes('"type":"custom-title"')) out.custom = field(line, 'customTitle') ?? out.custom
    else if (line.includes('"type":"ai-title"')) out.ai = field(line, 'aiTitle') ?? out.ai
    else if (line.includes('"type":"last-prompt"')) out.prompt = field(line, 'lastPrompt') ?? out.prompt
    else if (line.includes('"type":"user"')) out.hasPrompt = true
  }
  return out
}

export function sessionName(titles, running, record, id) {
  return titles?.custom || (running?.nameSource === 'user' ? running.name : null) || titles?.ai || record?.goal || (titles?.prompt ? clip(titles.prompt, 60) : null) || running?.name || id.slice(0, 8)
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
