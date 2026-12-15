// What counts as work on a task: an edit, or a shell command other than `board` itself. The first one
// a session makes moves the tasks it took from todo to progress. Reading and searching do not.
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const BOARD_CALL = /(^|&&|\|\||;|\n)\s*board(\s|$)/

export function isBoardCall(tool, input) {
  return tool === 'Bash' && BOARD_CALL.test(String(input?.command ?? ''))
}

export function startsWork(tool, input) {
  return EDITS.has(tool) || (tool === 'Bash' && !isBoardCall(tool, input))
}
