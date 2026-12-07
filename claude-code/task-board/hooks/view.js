// Drawing of the pane: three framed boxes stacked to fill it, 30% / 30% / 40% of its height.
// Each box is its own window over its rows, scrolled by the wheel over it. Pure: it gets the
// elements, a view model and the handlers, and returns the tree and where each box sits.
import { clip, formatAge, formatMs, formatStats, summarize } from './model.js'

const ICON = { pending: '○', in_progress: '◉', done: '✔', blocked: '✖' }
const COLOR = { pending: 'inactive', in_progress: 'claude', done: 'success', blocked: 'error' }
// Sessions use diamonds, tasks use circles, so the two never look alike.
const SESSION_MARK = {
  self: { icon: '◆', color: 'claude', label: 'this session' },
  open: { icon: '◈', color: 'success', label: 'open' },
  closed: { icon: '◇', color: 'inactive', label: 'closed' },
}
const PREVIEW_OPS = 3
const FRAME = 'subtle'

// The rows of each box: 30% and 30% for the first two, the rest for the third.
export function boxHeights(total) {
  const a = Math.max(3, Math.round(total * 0.3))
  const b = Math.max(3, Math.round(total * 0.3))
  return [a, b, Math.max(3, total - a - b)]
}

// One entry of a box: an element and the rows it takes.
const entry = (el, h = 1) => ({ el, h })

// Rows a wrapping text takes at this width.
const rowsOf = (text, width) => Math.max(1, Math.ceil(String(text).length / Math.max(1, width)))

function text(ui, value, props = {}) {
  return entry(ui.Text({ wrap: 'truncate-end', ...props, children: [value] }))
}

function wrapped(ui, value, width, props = {}) {
  return entry(ui.Text({ wrap: 'wrap', ...props, children: [value] }), rowsOf(value, width))
}

// A pressable row. Its children sit in a Box, so the Button is a card and shows the same focus bar as a session.
function card(ui, key, onPress, children, h = 1) {
  const { Box, Button } = ui
  return entry(Button({ key, plain: true, onPress, children: [Box({ flexDirection: h > 1 ? 'column' : 'row', children })] }), h)
}

function actions(ui, buttons, width) {
  const { Box, Button } = ui
  const length = buttons.reduce((sum, [, label]) => sum + label.length + 5, 0)
  return entry(Box({ flexDirection: 'row', flexWrap: 'wrap', columnGap: 1, children: buttons.map(([key, label, onPress]) => Button({ key, label, onPress })) }), Math.ceil(length / width))
}

// The first offset from which the rest fits in `rows`.
function lastOffset(entries, rows) {
  let used = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    used += entries[i].h
    if (used > rows) return i + 1
  }
  return 0
}

// A rounded frame drawn by hand, so the title sits in its top border: ╭─ Title subtitle ───╮
function frame(ui, { title, subtitle, width, height, entries, offset }) {
  const { Box, Text } = ui
  const inner = Math.max(1, height - 2)
  const max = lastOffset(entries, inner)
  const from = Math.min(Math.max(0, offset), max)
  const shown = []
  let used = 0
  for (const e of entries.slice(from)) {
    if (used + e.h > inner && shown.length) break
    shown.push(e.el)
    used += e.h
  }
  const below = entries.length - from - shown.length

  const room = Math.max(0, width - 6 - title.length)
  const sub = subtitle ? ' ' + clip(subtitle, Math.max(0, room - 1)) : ''
  const fill = Math.max(1, width - 4 - title.length - sub.length - 1)
  const top = Box({
    flexDirection: 'row',
    children: [
      Text({ color: FRAME, children: ['╭─ '] }),
      Text({ bold: true, color: 'claude', children: [title] }),
      Text({ dimColor: true, children: [sub + ' '] }),
      Text({ color: FRAME, children: ['─'.repeat(fill) + '╮'] }),
    ],
  })
  const marks = [from > 0 ? '↑ ' + from : '', below > 0 ? '↓ ' + below + ' more' : ''].filter(Boolean).join(' ')
  const label = marks ? '─ ' + marks + ' ' : ''
  const bottom = Text({ color: FRAME, children: ['╰' + label + '─'.repeat(Math.max(0, width - 2 - label.length)) + '╯'] })
  const side = Text({ color: FRAME, children: [Array(inner).fill('│').join('\n')] })
  const body = Box({ flexDirection: 'column', width: width - 4, height: inner, overflow: 'hidden', children: shown })
  return {
    el: Box({ flexDirection: 'column', width, height, children: [top, Box({ flexDirection: 'row', height: inner, children: [side, Text({ children: [' '] }), body, Text({ children: [' '] }), side] }), bottom] }),
    offset: from,
    max,
  }
}

// Box 1: this session's tasks. A task expands to its detail, git changes and tool calls.
function currentEntries(ui, vm, h, width) {
  const record = vm.mine
  if (!record || !record.tasks.length) return [text(ui, 'No plan yet.', { dimColor: true })]
  const out = []
  if (record.goal) out.push(wrapped(ui, record.goal, width))
  for (const task of record.tasks) {
    const key = 'c:' + task.id
    const open = vm.expanded.has(key)
    const active = task.status === 'in_progress'
    const time = task.startedAt !== undefined ? formatMs((task.endedAt ?? vm.now) - task.startedAt) : ''
    out.push(card(ui, key, h.toggle(key), [
      ui.Text({ color: COLOR[task.status], children: [ICON[task.status] + ' '] }),
      ui.Text({ bold: active, dimColor: task.status === 'pending', wrap: 'truncate-end', children: [task.title] }),
      ui.Text({ dimColor: true, children: ['  ' + [task.id, time].filter(Boolean).join(' · ')] }),
    ]))
    const status = [active ? task.phase : null, active ? vm.activity : null, task.note].filter(Boolean)
    if (status.length) out.push(text(ui, '  ' + status.join(' · '), { color: active ? 'warning' : 'subtle' }))
    if (open && task.detail) out.push(wrapped(ui, '  ' + task.detail, width))
    const stats = active ? vm.liveStats.get(task.title) : task.git?.stats
    if (open && stats) out.push(text(ui, '  ' + formatStats(stats), { color: 'suggestion' }))
    const ops = open ? task.ops : active ? task.ops.slice(-PREVIEW_OPS) : []
    for (const op of ops) out.push(text(ui, '  ' + (op.ok ? '· ' : '✖ ') + op.label + '  ' + formatMs(op.ms), { color: op.ok ? 'subtle' : 'error' }))
  }
  return out
}

// Box 2: work put off for later, in this session's scope. Its origin shows only when expanded.
function pendingEntries(ui, vm, h, width) {
  if (!vm.pending.length) return [wrapped(ui, 'Nothing put off for later. Tell Claude to leave something for later.', width, { dimColor: true })]
  const out = []
  for (const item of vm.pending) {
    const key = 'p:' + item.id
    out.push(card(ui, key, h.toggle(key), [
      ui.Text({ color: 'warning', children: ['▪ '] }),
      ui.Text({ wrap: 'truncate-end', children: [item.title] }),
      ui.Text({ dimColor: true, children: ['  ' + item.id] }),
    ]))
    if (!vm.expanded.has(key)) continue
    if (item.detail) out.push(wrapped(ui, '  ' + item.detail, width))
    out.push(text(ui, '  from ' + (item.origin.name ?? item.origin.sessionId) + ' · ' + formatAge(vm.now - item.createdAt), { dimColor: true }))
    if (item.origin.cwd !== vm.cwd) out.push(text(ui, '  ' + item.origin.cwd, { dimColor: true, wrap: 'truncate-start' }))
    out.push(actions(ui, [
      ['p-work:' + item.id, 'Work on it here', h.workHere(item.id)],
      ['p-open:' + item.id, 'Open its session', h.openSession(item.origin.sessionId, item.origin.cwd)],
      ['p-done:' + item.id, 'Done', h.resolve(item.id)],
    ], width))
  }
  return out
}

// Box 3: the sessions of this folder. This session first, then the newest first.
function sessionEntries(ui, vm, h, width) {
  if (!vm.here.length) return [text(ui, 'No sessions yet.', { dimColor: true })]
  const out = []
  for (const [n, s] of vm.here.entries()) {
    const key = 's:' + s.id
    const isSelf = s.id === vm.sessionId
    const mark = SESSION_MARK[isSelf ? 'self' : s.running ? 'open' : 'closed']
    const state = isSelf || s.running ? mark.label : 'closed ' + formatAge(vm.now - s.mtimeMs)
    const tasks = s.record?.tasks?.length ? summarize(s.record.tasks) + ' tasks · ' : ''
    if (n > 0) out.push(text(ui, ' '))
    out.push(card(ui, key, h.toggle(key), [
      ui.Box({ flexDirection: 'row', children: [ui.Text({ color: mark.color, children: [mark.icon + ' '] }), ui.Text({ bold: true, wrap: 'truncate-end', children: [s.name] })] }),
      ui.Text({ dimColor: true, wrap: 'truncate-end', children: ['  ' + tasks + state] }),
    ], 2))
    if (!vm.expanded.has(key)) continue
    if (!isSelf && !s.running) {
      out.push(actions(ui, [
        ['resume:' + s.id, 'Resume here', h.resumeHere(s.id)],
        ['tab:' + s.id, 'Open in new tab', h.openTab(s.id, vm.cwd, s.name)],
        ['delete:' + s.id, 'Delete', h.deleteSession(s.id, s.name)],
      ], width))
    } else if (!isSelf) {
      out.push(text(ui, '  open in another terminal', { dimColor: true }))
    }
    for (const task of s.record?.tasks ?? []) out.push(text(ui, '  ' + ICON[task.status] + ' ' + task.title, { color: COLOR[task.status] }))
  }
  return out
}

// The whole pane. Returns the tree and, for the wheel, each box's name, first row, height and last offset.
export function drawPane(ui, vm, h) {
  const width = Math.max(20, vm.width)
  const inner = width - 4
  const heights = boxHeights(vm.height)
  const specs = [
    { name: 'current', title: 'Current session', subtitle: vm.selfName + (vm.mine?.tasks.length ? ' · ' + summarize(vm.mine.tasks) : ''), entries: currentEntries(ui, vm, h, inner) },
    { name: 'pending', title: 'Pending in ' + vm.scopeName, subtitle: '', entries: pendingEntries(ui, vm, h, inner) },
    { name: 'sessions', title: 'Sessions here', subtitle: String(vm.here.length), entries: sessionEntries(ui, vm, h, inner) },
  ]
  const boxes = []
  let top = 0
  const children = specs.map((spec, i) => {
    const drawn = frame(ui, { ...spec, width, height: heights[i], offset: vm.offsets[spec.name] ?? 0 })
    boxes.push({ name: spec.name, top, height: heights[i], offset: drawn.offset, max: drawn.max })
    top += heights[i]
    return drawn.el
  })
  return { tree: ui.Box({ flexDirection: 'column', children }), boxes }
}
