// The JSON store this database replaced, read once: boards/<session id>.json (a session's board) and
// pending/<P-id>.json (a task). A board from before groups gets one group with its goal. Groups and
// steps get new ids in the order the groups were made, each group followed by its steps, and keep the
// ids they had (TA, TA1, or the older G1, T7) as legacyId. A group with a step that `take` added
// (note "from pending P7K2") works for that task.
export function fromJson(boards, items, nextId) {
  const tasks = items.map((it) => ({ ...it, title: String(it.title ?? ''), createdAt: it.createdAt ?? it.stageAt ?? 0 }))
  const known = new Set(tasks.map((it) => it.id))
  const members = new Map()
  const records = boards.map((stored) => {
    const record = boardOf(stored)
    for (const g of record.groups) members.set(g, record.tasks.filter((t) => t.group === g.legacyId))
    return record
  })
  const groups = records.flatMap((record) => record.groups.map((group, i) => ({ group, i })))
  groups.sort((a, b) => a.group.createdAt - b.group.createdAt || a.i - b.i)
  for (const { group } of groups) {
    group.id = nextId()
    const steps = members.get(group)
    const taskId = steps.map((t) => /^from pending (\S+)$/.exec(t.note ?? '')?.[1]).find((id) => known.has(id))
    if (taskId) group.taskId = taskId
    for (const step of steps) Object.assign(step, { id: nextId(), group: group.id })
  }
  return { items: tasks, boards: records }
}

// A stored board in the database's shape, its groups and steps still under their old ids.
function boardOf(stored) {
  const steps = Array.isArray(stored.tasks) ? stored.tasks : []
  const first = Math.min(...steps.map((t) => t.startedAt ?? Infinity), stored.updatedAt ?? Infinity)
  const start = Number.isFinite(first) ? first : 0
  let groups = (Array.isArray(stored.groups) ? stored.groups : []).map((g) => ({ legacyId: g.id, goal: g.goal ?? '', createdAt: g.createdAt ?? start }))
  if (!groups.length && (steps.length || stored.goal)) groups = [{ legacyId: 'TA', goal: stored.goal ?? '', createdAt: start }]
  const last = groups.at(-1)?.legacyId
  const tasks = steps.map((t) => ({
    group: groups.some((g) => g.legacyId === t.group) ? t.group : last,
    title: String(t.title ?? ''), status: t.status ?? 'pending', phase: t.phase, detail: t.detail, note: t.note,
    startedAt: t.startedAt, endedAt: t.endedAt, ops: Array.isArray(t.ops) ? t.ops : [], git: t.git, legacyId: t.id,
  }))
  return {
    sessionId: stored.sessionId, agent: stored.agent, terminal: stored.terminal, cwd: stored.cwd, transcript: stored.transcript,
    activity: stored.activity, turn: stored.turn, updatedAt: stored.updatedAt ?? 0, groups, tasks,
  }
}
