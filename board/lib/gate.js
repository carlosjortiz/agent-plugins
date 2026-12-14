// The board's gate, run as sync Claude Code hooks. Each prompt opens a turn; any board change
// plans it. An unplanned turn may look around and answer (FREE_CALLS tool calls, no edits): the
// next call, or any edit, is refused until the board has the request. In a planned turn, an edit or
// a shell command waits for a step in progress. A turn can't end while a step is in progress, and a
// planned turn is stopped once when its request still has steps waiting and none of them is blocked.
export const FREE_CALLS = 3
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const UNCOUNTED = new Set(['AskUserQuestion', 'ToolSearch'])
const BOARD_CALL = /(^|&&|\|\||;|\n)\s*board(\s|$)/

const NO_BOARD = 'The board has nothing for this request yet. Run `board goal "<request>"` and one `board add "<step>"` per step, '
  + 'or `board add "<step>" --group <request number>` / `board start <step number>` when it continues earlier work; then retry this call. '
  + 'Only a request answered in ' + FREE_CALLS + ' tool calls or fewer, with no edits, goes without a board.'

const NO_STEP = 'No step is in progress. Start the step this call belongs to with `board start <step number> --phase <phase>`, '
  + 'or `board add "<step>"` first when the plan lacks it; then retry this call. Read, Grep and Glob work without a step.'

const END_SILENTLY = 'Then end the turn with NO text at all: no summary, no status, no "still pending" note, no repeated question. '
  + 'Your previous message stays the one the user reads, and any new text would bury it.'

export function isBoardCall(tool, input) {
  return tool === 'Bash' && BOARD_CALL.test(String(input?.command ?? ''))
}

const needsStep = (tool, input) => EDITS.has(tool) || (tool === 'Bash' && !isBoardCall(tool, input))

// The turn after this tool call, and the reason to refuse the call, if any. `stepActive` is asked
// only when the answer depends on it.
export function gateTool(turn, tool, input, stepActive = () => true) {
  if (!turn || UNCOUNTED.has(tool) || isBoardCall(tool, input)) return { turn }
  if (turn.planned) return { turn, deny: needsStep(tool, input) && !stepActive() ? NO_STEP : null }
  const next = { ...turn, calls: (turn.calls ?? 0) + 1 }
  return { turn: next, deny: EDITS.has(tool) || next.calls > FREE_CALLS ? NO_BOARD : null }
}

// Why the turn can't end yet: a step left in progress, or, in a planned turn, steps of the latest
// request still waiting with none blocked. `record.tasks`: { id, status, group }.
export function gateStop(record, stopHookActive) {
  if (stopHookActive || !record?.turn) return null
  const tasks = record.tasks ?? []
  const open = tasks.filter((t) => t.status === 'in_progress').map((t) => t.id)
  if (open.length) {
    return open.join(', ') + ' is still in progress. Before ending the turn, close it: `board done ' + open[0] + ' --detail "<outcome>"`, '
      + '`board block ' + open[0] + ' --note "<what it waits for>"` when it waits on the user, or `board fail ' + open[0] + ' --note "<why>"`. '
      + END_SILENTLY
  }
  if (!record.turn.planned || record.group == null) return null
  const mine = tasks.filter((t) => t.group === record.group)
  const waiting = mine.filter((t) => t.status === 'pending').map((t) => t.id)
  if (!waiting.length || mine.some((t) => t.status === 'blocked')) return null
  const next = waiting[0]
  return waiting.join(', ') + ' of #' + record.group + ' still waiting, and no step of it is blocked. '
    + 'If the work goes on, go on with `board start ' + next + '`. Otherwise say why it stops: `board block ' + next + ' --note "<what it waits for>"` '
    + 'when it waits on the user, `board defer ' + next + ' --detail "<context a later session needs>"` when it is for later, '
    + 'or `board remove ' + next + '` when it is no longer needed. ' + END_SILENTLY
}
