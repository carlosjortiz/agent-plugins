# task-board

A Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview.md): a live task board in the band above the prompt. Claude sends its plan through the `board` tool (`mcp__task-board__board`), and the band shows:

```
Tasks · Build the task-board mod                         1/3 done
✔ Read the mods docs
◉ Write register.js                 coding · editing register.js
○ Write tests
```

- Status icons: `○` pending, `◉` in progress, `✔` done, `✖` blocked.
- The in-progress row shows its phase (planning, researching, coding, testing, reviewing, documenting, waiting) and, while Claude works, the tool call it runs now.
- A finished board shrinks to its header line when Claude is idle.
- Long lists fold the done tasks into one row.
- The board is saved per session id in the mod's `$.store`, so `/resume` brings it back. The 30 newest sessions are kept.
- Subagents do not get the tool. Only the main conversation writes the board.
- Collapse or expand the band with `ctrl+x ctrl+a`.

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes `--plugin-dir` for every folder in `D:\personal\agent-plugins\claude-code`, under the own roots only. In such a session, an edit to `hooks/register.js` hot-reloads at the end of the turn.

## Develop

Run from this folder:

```bash
claude plugin validate .
claude plugin test
```

Claude Code writes type declarations to `.claude-plugin/types/` when it loads the mod with `--plugin-dir`. They are generated, so git ignores them.
