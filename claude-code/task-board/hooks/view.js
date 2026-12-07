// Drawing of the pane: three rounded boxes. Pure: it gets the elements, a view model and the handlers.
import { formatAge, formatMs, formatStats, summarize } from './model.js'

const ICON = { pending: '○', in_progress: '◉', done: '✔', blocked: '✖' }
const COLOR = { pending: 'inactive', in_progress: 'claude', done: 'success', blocked: 'error' }
// Sessions use diamonds, tasks use circles, so the two never look alike.
const SESSION_MARK = {
  self: { icon: '◆', color: 'claude', label: 'this session' },
  open: { icon: '◈', color: 'success', label: 'open' },
  closed: { icon: '◇', color: 'inactive', label: 'closed' },
}
const PREVIEW_OPS = 3
const SESSIONS_SHOWN = 8

function box(ui, title, subtitle, children) {
  const { Box, Text } = ui
  return Box({
    flexDirection: 'column',
    borderStyle: 'round',
    borderColor: 'subtle',
    paddingX: 1,
    children: [
      Box({
        flexDirection: 'row',
        columnGap: 1,
        children: [Text({ bold: true, color: 'claude', children: [title] }), Text({ dimColor: true, wrap: 'truncate-end', children: [subtitle] })],
      }),
      ...children,
    ],
  })
}

function taskButton(ui, key, task, extra, onPress) {
  const { Text, Button } = ui
  return Button({
    key,
    plain: true,
    onPress,
    children: [
      Text({ color: COLOR[task.status], children: [ICON[task.status]] }),
      ' ',
      Text({ bold: task.status === 'in_progress', dimColor: task.status === 'pending', children: [task.title] }),
      Text({ dimColor: true, children: [extra ? '  ' + extra : ''] }),
    ],
  })
}

function line(ui, text, props = {}) {
  return ui.Text({ ...props, children: ['  ' + text] })
}

function actions(ui, buttons) {
  const { Box, Button } = ui
  return Box({
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 1,
    paddingLeft: 2,
    children: buttons.map(([key, label, onPress]) => Button({ key, label, onPress })),
  })
}

// Box 1: this session's tasks. A task expands to its detail, git changes and tool calls.
export function currentBox(ui, vm, h) {
  const { Text } = ui
  const record = vm.mine
  if (!record || !record.tasks.length) {
    return box(ui, 'Current session', vm.selfName, [Text({ dimColor: true, children: ['No plan yet.'] })])
  }
  const rows = [Text({ wrap: 'wrap', children: [record.goal] })]
  record.tasks.forEach((task) => {
    const key = 'c:' + task.id
    const open = vm.expanded.has(key)
    const active = task.status === 'in_progress'
    const time = task.startedAt !== undefined ? formatMs((task.endedAt ?? vm.now) - task.startedAt) : ''
    rows.push(taskButton(ui, key, task, [task.id, time].filter(Boolean).join(' · '), h.toggle(key)))
    const status = [active ? task.phase : null, active ? vm.activity : null, task.note].filter(Boolean)
    if (status.length) rows.push(line(ui, status.join(' · '), { color: active ? 'warning' : 'subtle' }))
    if (open && task.detail) rows.push(line(ui, task.detail, { wrap: 'wrap' }))
    const stats = active ? vm.liveStats.get(task.title) : task.git?.stats
    if (open && stats) rows.push(line(ui, formatStats(stats), { color: 'suggestion' }))
    const ops = open ? task.ops : active ? task.ops.slice(-PREVIEW_OPS) : []
    for (const op of ops) rows.push(line(ui, (op.ok ? '· ' : '✖ ') + op.label + '  ' + formatMs(op.ms), { color: op.ok ? 'subtle' : 'error' }))
  })
  return box(ui, 'Current session', vm.selfName + ' · ' + summarize(record.tasks), rows)
}

// Box 2: unfinished tasks of other sessions inside this session's scope, grouped by session, newest first.
export function pendingBox(ui, vm, h) {
  const { Text } = ui
  const groups = new Map()
  for (const p of vm.pending) {
    if (!groups.has(p.record.sessionId)) groups.set(p.record.sessionId, [])
    groups.get(p.record.sessionId).push(p)
  }
  const rows = []
  for (const [n, items] of [...groups.values()].entries()) {
    const { record, isOpen, sessionName } = items[0]
    const mark = isOpen ? SESSION_MARK.open : SESSION_MARK.closed
    const group = [
      ui.Box({
        flexDirection: 'column',
        children: [
          ui.Box({ flexDirection: 'row', children: [Text({ color: mark.color, children: [mark.icon + ' '] }), Text({ bold: true, wrap: 'truncate-end', children: [sessionName] })] }),
          Text({ dimColor: true, children: ['  ' + (isOpen ? 'open' : 'closed ' + formatAge(vm.now - record.updatedAt))] }),
        ],
      }),
    ]
    for (const p of items) {
      const key = 'p:' + p.ref
      group.push(taskButton(ui, key, p.task, p.task.id, h.toggle(key)))
      if (!vm.expanded.has(key)) continue
      if (p.task.detail) group.push(line(ui, p.task.detail, { wrap: 'wrap' }))
      if (record.cwd !== vm.cwd) group.push(line(ui, record.cwd, { dimColor: true, wrap: 'truncate-start' }))
      group.push(actions(ui, [
        ['p-work:' + p.ref, 'Work on it here', h.workHere(p.ref)],
        ['p-open:' + p.ref, 'Open its session', h.openSession(record.sessionId, record.cwd)],
        ['p-dismiss:' + p.ref, 'Dismiss', h.dismiss(p.ref)],
      ]))
    }
    rows.push(ui.Box({ flexDirection: 'column', marginTop: n === 0 ? 0 : 1, children: group }))
  }
  if (!rows.length) rows.push(Text({ dimColor: true, children: ['Nothing left open.'] }))
  return box(ui, 'Pending', vm.scopeLabel, rows)
}

// Box 3: every session opened from this folder, newest first. A session expands to its actions and tasks.
export function sessionsBox(ui, vm, h) {
  const { Text, Button } = ui
  const rows = []
  const shown = vm.showAllSessions ? vm.here : vm.here.slice(0, SESSIONS_SHOWN)
  for (const [n, s] of shown.entries()) {
    const key = 's:' + s.id
    const open = vm.expanded.has(key)
    const isSelf = s.id === vm.sessionId
    const mark = SESSION_MARK[isSelf ? 'self' : s.running ? 'open' : 'closed']
    const state = isSelf || s.running ? mark.label : 'closed ' + formatAge(vm.now - s.mtimeMs)
    const tasks = s.record?.tasks?.length ? summarize(s.record.tasks) + ' tasks · ' : ''
    const group = [
      Button({
        key,
        plain: true,
        onPress: h.toggle(key),
        children: [
          ui.Box({
            flexDirection: 'column',
            children: [
              ui.Box({ flexDirection: 'row', children: [Text({ color: mark.color, children: [mark.icon + ' '] }), Text({ bold: true, wrap: 'truncate-end', children: [s.name] })] }),
              Text({ dimColor: true, children: ['  ' + tasks + state] }),
            ],
          }),
        ],
      }),
    ]
    if (open && !isSelf && !s.running) {
      group.push(actions(ui, [
        ['resume:' + s.id, 'Resume here', h.resumeHere(s.id)],
        ['tab:' + s.id, 'Open in new tab', h.openTab(s.id, vm.cwd, s.name)],
        ['delete:' + s.id, 'Delete', h.deleteSession(s.id, s.name)],
      ]))
    } else if (open && !isSelf) {
      group.push(line(ui, 'open in another terminal', { dimColor: true }))
    }
    if (open) {
      for (const task of s.record?.tasks ?? []) {
        group.push(line(ui, ICON[task.status] + ' ' + task.title, { color: COLOR[task.status], wrap: 'truncate-end' }))
      }
    }
    rows.push(ui.Box({ flexDirection: 'column', marginTop: n === 0 ? 0 : 1, children: group }))
  }
  if (vm.here.length > SESSIONS_SHOWN) {
    rows.push(Button({ key: 'more-sessions', plain: true, onPress: h.toggleAllSessions, label: vm.showAllSessions ? 'Show fewer' : 'Show ' + (vm.here.length - SESSIONS_SHOWN) + ' more' }))
  }
  if (!rows.length) rows.push(Text({ dimColor: true, children: ['No sessions yet.'] }))
  rows.push(Text({ dimColor: true, children: [' '] }))
  rows.push(Text({ dimColor: true, wrap: 'wrap', children: [Object.values(SESSION_MARK).map((m) => m.icon + ' ' + m.label).join('   ')] }))
  return box(ui, 'Sessions here', vm.here.length + ' in this folder', rows)
}
