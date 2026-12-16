// Pure logic of task-board: no mods API calls here, so tests can call every function directly.

// blocked: waits for a decision or for something outside. failed: ended without the result.
export const STATUSES = ['pending', 'in_progress', 'done', 'blocked', 'failed']
export const PHASES = ['planning', 'researching', 'coding', 'testing', 'reviewing', 'documenting', 'waiting']
export const DAY = 24 * 60 * 60 * 1000

// ---------- the board: a session's requests, each a group of steps, changed by small operations ----------
//   Board = { goal, groups: Group[], tasks: Step[] }   (named as the panels read them: a group is a
//           request, a task is a step)
//   Group = { id: '1286', goal, createdAt, taskId? }   one per request; the last one is the current group.
//           taskId: the task ('1280') the request works for.
//   Step  = { id: '1287', group: '1286', title, status, phase?, detail?, note?, startedAt?, endedAt?, ops: Op[], git? }
//   Ids are digit strings from one sequence that every request, step and task of every session shares
//   (ctx.nextId), so a number names one thing for good. Text shows them as #1287.
//   `goal` repeats the current group's goal, for readers that know only one goal.

export const OPS = ['add', 'update', 'remove', 'goal', 'list', 'defer', 'take', 'resolve', 'pause', 'resume', 'stage', 'link', 'task', 'place', 'schedule', 'fire', 'delete']
const MARK = { pending: '○', in_progress: '◉', done: '✔', blocked: '⏸', failed: '✖' }

// '#12', '12' or 12 -> 12; anything else -> null.
function numberOf(value) {
  const m = /^#?(\d+)$/.exec(String(value ?? '').trim())
  return m ? Number(m[1]) : null
}

// A step, group or task as the command line names it ('12', '#12', 12) -> its id ('12'), or null.
export function idOf(value) {
  const n = numberOf(value)
  return n === null ? null : String(n)
}

// Why `value` is no id.
function notAnId(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 'needs an id, like 12 (a shell reads #12 as a comment: write 12 or "#12")'
  return value + ' is not an id: ids are numbers, like 12 (board list shows them)'
}

export function currentGroup(board) {
  return board.groups[board.groups.length - 1] ?? null
}

// The current group in full; each earlier group in one line with its count of done steps.
export function formatBoard(b) {
  const taskLine = (t) => '#' + t.id + ' ' + MARK[t.status] + ' ' + t.title + (t.status === 'in_progress' && t.phase ? ' [' + t.phase + ']' : '')
  const current = currentGroup(b)
  const out = []
  for (const g of b.groups.slice(0, -1)) {
    const mine = b.tasks.filter((t) => t.group === g.id)
    out.push('#' + g.id + ' ' + (g.goal || '(no goal)') + ' — ' + mine.filter((t) => t.status === 'done').length + '/' + mine.length + ' done')
  }
  if (current) {
    out.push('#' + current.id + ' Goal: ' + (current.goal || '(none)'))
    const mine = b.tasks.filter((t) => t.group === current.id)
    out.push(...(mine.length ? mine.map(taskLine) : ['(no tasks)']))
  } else out.push('(no tasks)')
  return out.join('\n')
}

// ---------- tasks: one global list of work, from put off for later to merged ----------
//   Item = { id: '1280', title, detail?, createdAt, origin: { sessionId, cwd, home?, name },
//            stage?, stageAt?, doneAt?, session?: { id, cwd, at }, branch?, base?, baseSha?,
//            issue?: { number }, pr?: { number, url?, state? }, pause?: { reason, at }, startOn?, mirrored?,
//            schedule?: { at, every?, last?, agent?, agentRun?, model?, where?, repo? }, run?: { agent?, ..., from? } }
//   The origin is where the item was put off: the session to open for its context. `home` is the
//   place it belongs to when that is not `cwd`: the repository of a linked worktree, or a place set by hand.
//   An item keeps its id for its whole life, through its stages (TASK_STAGES; none stored = backlog):
//   backlog: put off, no agent yet. todo: an agent's session took it.
//   progress: that session works on it; only here can it be paused, with the reason the person gives
//   (only the person pauses a task: an agent waiting for an answer is not a paused task). review: its pull
//   request is open. done: its pull request merged, its branch merged into its base, or set by hand.
//   `branch`, `base` and `baseSha` are where the session worked when it took the item: its branch, the
//   branch of the repository's main checkout when that is a linked worktree, and the commit it started from.
//   `startOn` holds the task in todo, whatever its session does, until something starts it: a command
//   (`/aa:mode`) that a prompt of its session opens with, or another name (`issue-analyze`) for the skill
//   that runs `board stage <id> progress`. `mirrored` is the stage last sent to its issue's GitHub
//   project item (lib/mirror.js).
//   `schedule` starts a backlog task by itself: at `at`, and with `every` (EVERY) again and again. It
//   says how: the agent (`agentRun` its command line, for one that is not Claude), its model, and
//   `where` (WHERES): a worktree of `repo` on a branch of its own, or the task's folder as it is. What
//   fires it (the `fire` op) moves that to `run` and leaves the start to the caller: a task scheduled
//   once is the one to start; a repeating one stays in the backlog with its next `at`, and each firing
//   makes a copy to start (`run.from`: the task it repeats).

export const TASK_STAGES = ['backlog', 'todo', 'progress', 'review', 'done']
// The stages of a task a session holds.
export const OPEN_STAGES = ['todo', 'progress', 'review']
export const stageOfItem = (item) => (TASK_STAGES.includes(item?.stage) ? item.stage : 'backlog')

export const EVERY = ['hour', 'day', 'weekdays', 'week']
export const WHERES = ['worktree', 'space']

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

// The next time after `now` of a schedule that ran at `at`: the same local time of day, one step of
// `every` at a time, so the runs missed while nothing looked are skipped, not made up for.
export function nextRun(at, every, now) {
  const d = new Date(at)
  do {
    if (every === 'hour') d.setHours(d.getHours() + 1)
    else d.setDate(d.getDate() + (every === 'week' ? 7 : 1))
  } while (d.getTime() <= now || (every === 'weekdays' && [0, 6].includes(d.getDay())))
  return d.getTime()
}

const pad = (n) => String(n).padStart(2, '0')
export function formatTime(ms) {
  const d = new Date(ms)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}
const formatSchedule = (s) => formatTime(s.at) + (s.every ? ', every ' + (s.every === 'weekdays' ? 'weekday' : s.every) : '')

// The issue number a branch names after a type prefix: issue-start's feat/123-short-name, or a story's
// story/123. release/2024-12 names none.
export function issueFromBranch(branch) {
  const m = /(?:^|\/)(?:feat|fix|refactor|chore|perf|docs|test|build|ci|style|story)\/(\d+)(?:-|$)/.exec(String(branch ?? ''))
  return m ? Number(m[1]) : null
}

// What the gate does for a session on `branch` of `repo`: { take: id } the task waiting for the branch
// (linked to it, or to the issue it names), { create: title } a task for the branch's issue, or null.
// Waiting: in backlog, or in todo with no session (herdr's Create task button). Null when the session
// holds an open task, it held one for this branch before (closed on purpose stays closed), another
// session works on it, or nothing waits and the branch names no issue.
export function autoTask({ sessionId, branch, repo, items }) {
  const issue = issueFromBranch(branch)
  if (items.some((it) => it.session?.id === sessionId && OPEN_STAGES.includes(stageOfItem(it)))) return null
  const same = items.filter((it) => (it.branch === branch || (issue && it.issue?.number === issue)) && isUnder(it.repo ?? it.origin?.home ?? it.origin?.cwd, repo))
  const waits = (it) => stageOfItem(it) === 'backlog' || (stageOfItem(it) === 'todo' && !it.session)
  if (same.some((it) => it.session?.id === sessionId || (OPEN_STAGES.includes(stageOfItem(it)) && !waits(it)))) return null
  const waiting = same.find(waits)
  if (waiting) return { take: waiting.id }
  if (!issue) return null
  const name = branch.replace(/^.*?\/\d+-?/, '').replace(/-/g, ' ')
  return { create: '#' + issue + (name ? ' ' + name : '') }
}

// Put an item in `stage`: when it got there, done's date, and nothing left of a stage it leaves.
export function setStage(item, stage, now) {
  if (stageOfItem(item) === stage) return
  item.stage = stage
  item.stageAt = now
  if (stage === 'done') item.doneAt = now
  else delete item.doneAt
  if (stage !== 'progress') delete item.pause
  if (stage !== 'backlog' && stage !== 'todo') delete item.startOn
  if (stage === 'backlog') delete item.session
  else delete item.schedule
}

// The items a session took that it now works on (it started a step): todo -> progress.
export function advanceTaken(items, sessionId, now) {
  const moved = []
  for (const it of items) {
    if (it.session?.id !== sessionId || stageOfItem(it) !== 'todo' || it.startOn) continue
    const next = { ...it }
    setStage(next, 'progress', now)
    moved.push(next)
  }
  return moved
}

export function formatPending(items) {
  const backlog = items.filter((it) => stageOfItem(it) === 'backlog')
  if (!backlog.length) return 'Pending is empty here.'
  return backlog.map((it) => '#' + it.id + ' ' + it.title + (it.schedule ? ' (scheduled ' + formatSchedule(it.schedule) + ')' : '') + (it.detail ? ' — ' + it.detail : '')).join('\n')
}

// Every task with its stage, the open ones first.
export function formatTasks(items) {
  if (!items.length) return 'No tasks here.'
  const order = (it) => ['progress', 'todo', 'review', 'backlog', 'done'].indexOf(stageOfItem(it))
  return [...items].sort((a, b) => order(a) - order(b)).map((it) => '#' + it.id + ' [' + stageOfItem(it) + '] ' + it.title
    + (it.issue ? ' #' + it.issue.number : '') + (it.pr ? ' PR #' + it.pr.number + (it.pr.state ? ' ' + it.pr.state.toLowerCase() : '') : '')
    + (it.pause ? ' (paused: ' + it.pause.reason + ')' : '')).join('\n')
}

// The items that belong inside `scope`, newest first.
export function pendingInScope(items, scope) {
  return items.filter((it) => scope.some((root) => isUnder(it.origin?.home ?? it.origin?.cwd, root))).sort((a, b) => b.createdAt - a.createdAt)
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
// ctx: { pending: the items in scope, mine: the items this session took (any scope), origin: this session
//        ({ sessionId, cwd, name }), nextId: () => a new id for a step, group or task,
//        all: the items of every place, for a `delete` with `any` }
// Returns { error } or { board, lines, started, finished, changed, items, linked, deleted }: `items` are the
// task items to write (new or changed), `linked` the ids of those a session just took,
// `deleted` the ids of those to delete.
export function applyOps(board, ops, now, ctx = {}) {
  if (!Array.isArray(ops) || !ops.length) return { error: 'ops must be a non-empty list' }
  const b = JSON.parse(JSON.stringify({ groups: [], tasks: [], ...board }))
  const put = new Map()
  const deleted = new Set()
  const linked = []
  const moves = { started: [], finished: [] }
  const lines = []
  let changed = false
  // The step or group `value` names: { found } or { why } it names none.
  const named = (list, value, what) => {
    const id = idOf(value)
    if (id === null) return { why: notAnId(value) }
    const found = list.find((x) => x.id === id)
    return found ? { found } : { why: 'no ' + what + ' #' + id }
  }
  // The task `value` names, as this run left it: { found } a copy, so the caller's list stays as stored,
  // or { why } it names none.
  const namedTask = (value, missing) => {
    const id = idOf(value)
    if (id === null) return { why: notAnId(value) }
    const it = deleted.has(id) ? null : put.get(id) ?? (ctx.pending ?? []).find((x) => x.id === id)
    return it ? { found: JSON.parse(JSON.stringify(it)) } : { why: missing(id) }
  }
  const items = () => [...(ctx.pending ?? []).filter((x) => !put.has(x.id) && !deleted.has(x.id)), ...put.values()]
  const session = () => ({ id: ctx.origin?.sessionId, cwd: ctx.origin?.cwd, at: now })
  // The open task this session took last: a new group works for it too.
  const openTask = () => [...(ctx.mine ?? []).filter((x) => !put.has(x.id) && !deleted.has(x.id)), ...put.values()]
    .filter((it) => it.session?.id === ctx.origin?.sessionId && OPEN_STAGES.includes(stageOfItem(it)))
    .sort((x, y) => (x.session.at ?? 0) - (y.session.at ?? 0)).pop()?.id
  // A new group at the end of the board: the current one from now on.
  const openGroup = (goal, taskId = openTask()) => {
    const group = { id: ctx.nextId(), goal, createdAt: now, ...(taskId ? { taskId } : {}) }
    b.groups.push(group)
    return group
  }
  const emptyGroup = (g) => g && !b.tasks.some((t) => t.group === g.id)
  for (const [i, op] of ops.entries()) {
    const fail = (why) => ({ error: 'op ' + (i + 1) + ' (' + op?.op + '): ' + why })
    if (!op || !OPS.includes(op.op)) return fail('op must be one of ' + OPS.join(', '))
    if (op.op === 'add') {
      if (typeof op.title !== 'string' || !op.title.trim()) return fail('add needs a title')
      const same = b.tasks.find((t) => t.title === op.title.trim() && t.status !== 'done')
      if (same) {
        lines.push('#' + same.id + ' already exists')
        continue
      }
      const group = op.group === undefined ? { found: currentGroup(b) ?? openGroup('') } : named(b.groups, op.group, 'group')
      if (group.why) return fail(group.why)
      const before = op.before === undefined ? { found: null } : named(b.tasks, op.before, 'step')
      if (before.why) return fail(before.why)
      const task = { id: ctx.nextId(), group: group.found.id, title: op.title.trim(), status: 'pending', ops: [] }
      const why = setFields(task, { ...op, title: undefined }, now, moves)
      if (why) return fail(why)
      b.tasks.splice(before.found ? b.tasks.indexOf(before.found) : b.tasks.length, 0, task)
      lines.push('added #' + task.id)
      changed = true
    } else if (op.op === 'update') {
      const { found: task, why: missing } = named(b.tasks, op.id, 'step')
      if (missing) return fail(missing)
      const why = setFields(task, op, now, moves)
      if (why) return fail(why)
      lines.push('updated #' + task.id)
      changed = true
    } else if (op.op === 'remove') {
      const { found: task, why } = named(b.tasks, op.id, 'step')
      if (why) return fail(why)
      b.tasks.splice(b.tasks.indexOf(task), 1)
      lines.push('removed #' + task.id)
      changed = true
    } else if (op.op === 'goal') {
      // A new goal opens a new group, unless the current group has no step yet or `same` asks to rename it.
      if (typeof op.goal !== 'string') return fail('goal needs a goal')
      const current = currentGroup(b)
      if (current && (op.same || emptyGroup(current))) {
        current.goal = op.goal.trim()
        lines.push('goal set on #' + current.id)
      } else {
        lines.push('new group #' + openGroup(op.goal.trim()).id)
      }
      changed = true
    } else if (op.op === 'list') {
      lines.push(op.scope === 'pending' ? formatPending(items()) : op.scope === 'tasks' ? formatTasks(items()) : formatBoard(b))
    } else if (op.op === 'defer') {
      // Put work off: a step of this board (it leaves the board), or a new item from a title.
      const step = op.id === undefined ? { found: null } : named(b.tasks, op.id, 'step')
      if (step.why) return fail(step.why)
      const task = step.found
      const title = typeof op.title === 'string' && op.title.trim() ? op.title.trim() : task?.title
      if (!title) return fail('defer needs a title or the id of a step')
      const detail = typeof op.detail === 'string' && op.detail.trim() ? op.detail.trim() : task?.detail
      if (task) {
        b.tasks.splice(b.tasks.indexOf(task), 1)
        changed = true
      }
      const same = items().find((it) => it.title === title && it.origin?.sessionId === ctx.origin?.sessionId && stageOfItem(it) === 'backlog')
      if (same) {
        lines.push('#' + same.id + ' already pending')
        continue
      }
      const item = { id: ctx.nextId(), title, createdAt: now, origin: ctx.origin, stage: 'backlog', stageAt: now }
      if (detail) item.detail = detail
      put.set(item.id, item)
      lines.push('deferred ' + (task ? '#' + task.id + ' ' : '') + 'as #' + item.id)
    } else if (op.op === 'take') {
      // The item stays: it moves to todo and remembers the session that took it. Its step goes in a
      // group that works for it: the current one while it has no step, else a new one.
      const { found: item, why } = namedTask(op.id, (id) => 'no pending item #' + id + '; list with scope pending')
      if (why) return fail(why)
      if (!['backlog', 'todo'].includes(stageOfItem(item))) return fail('#' + item.id + ' is in ' + stageOfItem(item) + ', not waiting for an agent')
      // `auto`: the gate took it for the session's branch; the session plans its own steps.
      const current = currentGroup(b)
      const group = emptyGroup(current) ? current : openGroup(item.title, item.id)
      group.taskId = item.id
      if (!group.goal) group.goal = item.title
      setStage(item, 'todo', now)
      item.session = session()
      put.set(item.id, item)
      linked.push(item.id)
      if (op.auto) {
        lines.push('took #' + item.id)
        changed = true
        continue
      }
      const task = { id: ctx.nextId(), group: group.id, title: item.title, status: 'pending', ops: [], note: 'from pending #' + item.id }
      if (item.detail) task.detail = item.detail
      b.tasks.push(task)
      lines.push('took #' + item.id + ' as #' + task.id)
      changed = true
    } else if (op.op === 'resolve') {
      const { found: item, why } = namedTask(op.id, (id) => 'no pending item #' + id)
      if (why) return fail(why)
      setStage(item, 'done', now)
      put.set(item.id, item)
      lines.push('resolved #' + item.id)
    } else if (op.op === 'delete') {
      // Gone for good, with its history: for a task made by mistake, where `resolve` says it was done.
      // The requests that worked for it stay, for no task.
      const id = idOf(op.id)
      const item = op.any && id !== null && !deleted.has(id) ? (ctx.all ?? []).find((x) => x.id === id) : null
      const { found, why } = item ? { found: item } : namedTask(op.id, (n) => 'no task #' + n + '; list with board tasks')
      if (why) return fail(why)
      put.delete(found.id)
      deleted.add(found.id)
      for (const g of b.groups) if (g.taskId === found.id) delete g.taskId
      lines.push('deleted #' + found.id + ' ' + found.title)
    } else if (op.op === 'task') {
      // This session's work as a task of its own, already in progress (in todo with `auto`, until a
      // step starts): the current goal unless titled.
      // The current group works for it from now on; with `auto` (the gate made it for the session's
      // branch) only a group with no step yet, else a new one.
      const current = currentGroup(b)
      const title = typeof op.title === 'string' && op.title.trim() ? op.title.trim() : current?.goal
      if (!title) return fail('task needs a title, or a goal on this board')
      const item = { id: ctx.nextId(), title, createdAt: now, origin: ctx.origin, stage: op.auto ? 'todo' : 'progress', stageAt: now, session: session() }
      put.set(item.id, item)
      linked.push(item.id)
      const group = (op.auto ? emptyGroup(current) && current : current) || openGroup(title, item.id)
      group.taskId = item.id
      if (!group.goal) group.goal = title
      lines.push('task #' + item.id + ' in progress')
      changed = true
    } else {
      const { found: item, why } = namedTask(op.id, (id) => 'no task #' + id + '; list with board tasks')
      if (why) return fail(why)
      if (op.op === 'pause') {
        if (stageOfItem(item) !== 'progress') return fail('#' + item.id + ' is in ' + stageOfItem(item) + '; only a task in progress pauses')
        if (typeof op.reason !== 'string' || !op.reason.trim()) return fail('pause needs a reason')
        item.pause = { reason: op.reason.trim(), at: now }
        lines.push('paused #' + item.id)
      } else if (op.op === 'resume') {
        if (!item.pause) return fail('#' + item.id + ' is not paused')
        delete item.pause
        lines.push('resumed #' + item.id)
      } else if (op.op === 'stage') {
        if (!TASK_STAGES.includes(op.stage)) return fail('stage must be one of ' + TASK_STAGES.join(', '))
        if (op.startOn !== undefined && (typeof op.startOn !== 'string' || !op.startOn.trim())) return fail('startOn must name what starts the task, such as /aa:mode')
        setStage(item, op.stage, now)
        if (op.startOn && ['backlog', 'todo'].includes(op.stage)) item.startOn = op.startOn
        lines.push('#' + item.id + ' in ' + op.stage)
      } else if (op.op === 'link') {
        if (op.issue === undefined && op.pr === undefined && op.branch === undefined) return fail('link needs an issue, a pr or a branch')
        if (op.branch !== undefined) {
          if (typeof op.branch !== 'string' || !op.branch.trim()) return fail('branch must be a branch name')
          item.branch = op.branch.trim()
        }
        for (const key of ['issue', 'pr']) {
          if (op[key] === undefined) continue
          const number = numberOf(op[key])
          if (!number) return fail(key + ' must be a number')
          if (item[key]?.number !== number) item[key] = { number }
        }
        lines.push('linked #' + item.id)
      } else if (op.op === 'schedule') {
        if (stageOfItem(item) !== 'backlog') return fail('#' + item.id + ' is in ' + stageOfItem(item) + '; only a backlog task is scheduled')
        if (op.off) {
          delete item.schedule
          lines.push('#' + item.id + ' no longer scheduled')
        } else {
          const next = { ...item.schedule }
          if (op.at !== undefined) {
            const at = timeOf(op.at, now)
            if (at === null) return fail('at must be a time, like "09:00" or "2026-12-17 09:00"')
            next.at = at
          }
          if (next.at === undefined) return fail('schedule needs when: --at "09:00" or --at "2026-12-17 09:00"')
          if (op.every !== undefined) {
            if (op.every === 'once' || op.every === '') delete next.every
            else if (!EVERY.includes(op.every)) return fail('every must be one of once, ' + EVERY.join(', '))
            else next.every = op.every
          }
          if (op.where !== undefined) {
            if (!WHERES.includes(op.where)) return fail('where must be one of ' + WHERES.join(', '))
            next.where = op.where
          }
          for (const key of ['agent', 'model', 'repo']) {
            if (op[key] === undefined) continue
            if (typeof op[key] !== 'string') return fail(key + ' must be text')
            if (op[key].trim()) next[key] = op[key].trim()
            else delete next[key]
          }
          if (op.agentRun !== undefined) {
            if (op.agentRun === null) delete next.agentRun
            else if (!Array.isArray(op.agentRun) || !op.agentRun.length || op.agentRun.some((x) => typeof x !== 'string')) return fail('agentRun must be a command line as a list of texts')
            else next.agentRun = op.agentRun
          }
          item.schedule = next
          lines.push('#' + item.id + ' scheduled ' + formatSchedule(next))
        }
      } else if (op.op === 'fire') {
        // The task to start now, taken out of the schedule in the same write, so two that look at once
        // start it once: the task itself, or the copy a repeating one makes.
        if (!item.schedule) return fail('#' + item.id + ' has no schedule')
        if (stageOfItem(item) !== 'backlog') return fail('#' + item.id + ' is in ' + stageOfItem(item) + ', not in the backlog')
        if (item.schedule.at > now && !op.force) return fail('#' + item.id + ' is due ' + formatTime(item.schedule.at))
        const { at, every, last, ...run } = item.schedule
        if (every) {
          const copy = { id: ctx.nextId(), title: item.title, createdAt: now, origin: item.origin, stage: 'backlog', stageAt: now, run: { ...run, from: item.id } }
          if (item.detail) copy.detail = item.detail
          put.set(copy.id, copy)
          item.schedule = { ...item.schedule, at: nextRun(at, every, now), last: now }
          lines.push('fired #' + item.id + ' as #' + copy.id)
        } else {
          delete item.schedule
          item.run = run
          lines.push('fired #' + item.id + ' as #' + item.id)
        }
      } else if (op.op === 'place') {
        // The folder the task belongs to: where its work continues, with or without a session there.
        if (typeof op.cwd !== 'string' || !op.cwd.trim()) return fail('place needs a folder')
        item.origin = { ...item.origin, cwd: op.cwd, home: op.home ?? op.cwd }
        lines.push('#' + item.id + ' placed in ' + op.cwd)
      }
      put.set(item.id, item)
    }
  }
  b.goal = currentGroup(b)?.goal ?? ''
  return { board: b, lines, started: moves.started, finished: moves.finished, changed, items: [...put.values()], linked, deleted: [...deleted] }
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
  const group = currentGroup(board)
  const tasks = board.tasks.filter((t) => t.group === group?.id)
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
