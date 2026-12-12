// The board's gate, run as sync Claude Code hooks. Each prompt opens a turn; any board change
// plans it. An unplanned turn may look around and answer (FREE_CALLS tool calls, no edits): the
// next call, or any edit, is refused until the board has the request. A turn can't end while a
// task is still in progress.
export const FREE_CALLS = 3
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const UNCOUNTED = new Set(['AskUserQuestion', 'ToolSearch'])
const BOARD_CALL = /(^|&&|\|\||;|\n)\s*board(\s|$)/

const NO_BOARD = 'The board has nothing for this request yet. Run `board goal "<request>"` and one `board add "<step>"` per step, '
  + 'or `board add "<step>" --group <request number>` / `board start <step number>` when it continues earlier work; then retry this call. '
  + 'Only a request answered in ' + FREE_CALLS + ' tool calls or fewer, with no edits, goes without a board.'

export function isBoardCall(tool, input) {
  return tool === 'Bash' && BOARD_CALL.test(String(input?.command ?? ''))
}

// The turn after this tool call, and the reason to refuse the call, if any.
export function gateTool(turn, tool, input) {
  if (!turn || turn.planned || UNCOUNTED.has(tool) || isBoardCall(tool, input)) return { turn }
  const next = { ...turn, calls: (turn.calls ?? 0) + 1 }
  return { turn: next, deny: EDITS.has(tool) || next.calls > FREE_CALLS ? NO_BOARD : null }
}

// Why the turn can't end yet, if a task was left in progress.
export function gateStop(record, stopHookActive) {
  if (stopHookActive || !record?.turn) return null
  const open = (record.tasks ?? []).filter((t) => t.status === 'in_progress').map((t) => t.id)
  if (!open.length) return null
  return open.join(', ') + ' is still in progress. Before ending the turn, close it: `board done ' + open[0] + ' --detail "<outcome>"`, '
    + '`board block ' + open[0] + ' --note "<what it waits for>"` when it waits on the user, or `board fail ' + open[0] + ' --note "<why>"`. '
    + 'Then end the turn with NO text at all: no summary, no status, no "still pending" note, no repeated question. '
    + 'Your previous message stays the one the user reads, and any new text would bury it.'
}
