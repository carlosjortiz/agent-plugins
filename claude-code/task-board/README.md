# task-board

A Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview.md) that shows Claude's plan as a live, clickable task list. Claude sends its plan through the `board` tool (`mcp__task-board__board`).

It draws in two places:

- **The pane "Tasks"**: a sidebar on the right in a wide fullscreen terminal, or a framed box above the prompt otherwise. It lists every task, also after all of them are done.
- **One line above the prompt**: the current task, its phase and what Claude runs now, and the progress. Press it to open the pane.

```
Build the task-board mod
1/3 done · press a task for details

✔ Read the mods docs  2m 10s
◉ Write register.js  45s
   coding · editing register.js
   · reading api.md  120ms
   · editing register.js  80ms
○ Write tests
```

## Use the pane

- Press a task to expand it. It shows the task's detail and every tool call made while it was in progress, with the time and a `✖` for a call that failed. Press it again to fold it.
- The pane opens by itself with the first plan of a session. A terminal narrower than 144 columns holds it back until you open it yourself once (then 110 columns are enough).
- `/board` opens the pane and gives it the keyboard. It works while Claude is working.
- With the keyboard: `Tab` or the arrows move between tasks, `Enter` expands one, and `Esc` goes back to the prompt.
- `ctrl+x` then `x` closes the pane. `ctrl+x` then an arrow resizes it. `ctrl+x` then `ctrl+a` hides or shows the line above the prompt.

## What is kept

- Status icons: `○` pending, `◉` in progress, `✔` done, `✖` blocked.
- Tasks keep their tool calls and times by title when Claude sends the board again. Each task keeps its last 40 tool calls.
- The board is saved per session id in the mod's `$.store`, so `/resume` brings it back. The 30 newest sessions are kept.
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
