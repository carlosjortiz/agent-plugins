# task-board

A Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview.md) that shows Claude's plan as a live, clickable task list, for this session and for the other sessions of the same workspace. Claude sends its plan through the `board` tool (`mcp__task-board__board`).

It draws in two places:

- **The pane "Tasks"**: it opens when the session starts. In a fullscreen terminal it is a sidebar on the right at about 15% of the width, with the same background as the transcript. In a classic terminal it is a box above the prompt.
- **One line above the prompt**: the current task, its phase and what Claude runs now, and the progress. Press it to open the pane.

```
▾ Build the task-board mod  1/3 done · this session
✔ Read the mods docs  2m 10s
◉ Write register.js  45s
   coding · editing register.js
   · reading api.md  120ms
○ Write tests

Other sessions here
▸ Fix the login bug  0/1 done · 5m ago
```

## Use the pane

- Press a session to fold or unfold its tasks. This session starts unfolded.
- Press a task to expand it. It shows the task's detail and every tool call made while it was in progress, with the time and a `✖` for a call that failed.
- `/board` opens the pane and gives it the keyboard. It works while Claude is working.
- With the keyboard: `Tab` or the arrows move between rows, `Enter` presses one, and `Esc` goes back to the prompt.
- `ctrl+x` then `x` closes the pane. `ctrl+x` then an arrow resizes it. `ctrl+x` then `ctrl+a` hides or shows the line above the prompt.

Claude Code limits two things:

- A pane that a mod opens by itself shows only in a terminal of at least 144 columns, or 110 after you opened it once with `/board`.
- A width that you set with the mouse or `ctrl+x` and an arrow wins over the 15%, in this session and the next ones.

## The record

- Each session keeps one record in the mod's `$.store` (`~/.claude/plugins/store/`), under `board:<session id>`. A session writes only its own record, and each write replaces it, so the same board sent twice gives the same record and sessions never overwrite each other.
- A record holds the session id, the workspace, the time of the last change, the goal, and the tasks.
- The workspace is the git repository root, or the session folder outside a repository.
- Every 3 seconds, each session reads the records of its workspace. It shows the 10 newest of the last 7 days and deletes records older than 30 days.
- Tasks keep their tool calls and times by title when Claude sends the board again. Each task keeps its last 40 tool calls.
- `/resume` brings the session's board back, because the record is keyed by the session id.
- Subagents do not get the tool. Their work shows as one `delegating: …` call in the task that started them.

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes `--plugin-dir` for every folder in `D:\personal\agent-plugins\claude-code`, under the own roots only. In such a session, an edit to `hooks/register.js` hot-reloads at the end of the turn.

## Develop

Run from this folder:

```bash
claude plugin validate .
claude plugin test
```

Claude Code writes type declarations to `.claude-plugin/types/` when it loads the mod with `--plugin-dir`. They are generated, so git ignores them.
