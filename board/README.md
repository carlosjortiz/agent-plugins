# board

A task board for coding agents. Agents write their plan through this CLI, and herdr's **Tasks** tab (`D:\personal\herdr-config\mods\tasks`) shows it.

```
Claude Code ──hooks (each tool call)──┐
            ──Bash: board add / done…─┼─▶ board.mjs ─▶ ~/.agent-board/ ─▶ herdr: Tasks tab
```

## Commands

The session comes from `$CLAUDE_CODE_SESSION_ID`, or `--session <id>`. `board help` prints this list.

| Command | What it does |
| --- | --- |
| `board goal "<text>" [--same]` | Each goal is a group of steps, one per request, with a letter id: `TA`, `TB`... (`TAA` after `TZ`). A new goal opens a new group once the current one has steps; `--same` only renames the current group. The Tasks tab shows each group as a foldable section, newest first. |
| `board add "<title>" [--status s] [--phase p] [--detail d] [--before TA2] [--group TA]` | Adds a step to the current group (or to `--group`) and prints its id: the group's id and its number in the group (`TA1`, `TA2`, then `TB1` in the next group). A title that is already open answers its id, so a retry adds nothing. |
| `board update TA2 [--status s] [--phase p] [--detail d] [--note n] [--title t]` | Changes only the fields given. |
| `board start TA2 [--phase p]`, `board done TA2 [--detail d]`, `board block TA2 --note n` | Shortcuts for the usual status changes. |
| `board remove TA2`, `board list` | Removes a step. Prints the board. Ids are never reused. Boards saved with the older ids (`G1`, `T7`) get letter ids when they are next read. |
| `board defer [TA3] [--title t] [--detail d]` | Puts work off for later: a step of this board (it leaves the board) or a new item. `detail` holds the context a later session needs. |
| `board pending`, `board take P7K2`, `board resolve P7K2` | Lists the backlog in scope; takes one item for this session (it moves to todo and a step joins this board); marks one item done. |
| `board tasks` | Lists every task in scope with its stage, issue, pull request and pause. |
| `board task --from-session [--title t]` | Makes this session's work a task of its own, in progress: the current goal unless titled. |
| `board pause P7K2 --reason "<why>"`, `board resume P7K2` | Pauses a task in progress because it waits on a third party: someone else's decision that may change it, or another task that must land first. The anchor shows the reason; resume clears it. Not for an agent waiting on you: that is the agent's "Needs you". |
| `board stage P7K2 <stage>`, `board link P7K2 [--issue 12] [--pr 57]` | Sets a task's stage by hand; links its issue or pull request. |
| `board ops '<json>'` | Runs a list of operations in one call. One bad operation changes nothing. |
| `board hook` | Reads a Claude Code hook event on stdin and records the live activity. |
| `board gate` | The same as a sync hook. After each user message it refuses an edit, or a tool call past the third, until the board changes for that request, and it refuses to end a turn while a step is in progress. A failure lets everything through. |
| `board view --cwd <dir> [--terminal <id>]` | Prints the Tasks tab's data as JSON. |
| `board agents --cwd <dir>...` | Prints the place's tasks (done ones for a week) and its open Claude sessions, each with the task it works on, as JSON (the anchor tab's board). Starts `board refresh-tasks` in the background at most once a minute. |
| `board refresh-tasks` | Asks gh and git where each open task stands: an open pull request puts it in review, a merged one in done, and so does a worktree branch merged into its base without one. |
| `board session-delete <id> --cwd <dir>` | Deletes a closed Claude session's transcript and board. |

Phases: `planning`, `researching`, `coding`, `testing`, `reviewing`, `documenting`, `waiting`.

## Files

- `~/.agent-board/boards/<session id>.json`: one board per session, with its folder, its herdr terminal (`$HC_TERMINAL_ID`), the steps, and the live activity. Only that session writes it.
- `~/.agent-board/pending/<id>.json`: one file per task, from the moment it is put off: the session it came from, its stage, the session that took it with its repository, branch, base and starting commit, its issue, pull request and pause. A task done over 30 days ago is deleted.

## A task's life

```
defer ─▶ backlog ─take─▶ todo ─request or step─▶ progress ─PR open─▶ review ─PR merged─▶ done
                                                   │ pause --reason / resume        (or the worktree branch merged into its base)
```

The Tasks tab's To do box shows the backlog. The anchor tab shows every stage, and above it the open agents that work on no task.
- `~/.agent-board/cache/`: titles read from Claude's transcripts, so each transcript is read once.

Every write replaces a whole file (temp file, then rename) under a lock, so a reader never sees half a file.

## Scope of the pending list

Each level shows its own items and the items of everything inside it.

- At a workspace root (from herdr's workspaces): the whole workspace.
- In a devspace (a folder named `*-devspace`, or with `.claude/devspace.config.json`): the devspace and its repos.
- In a code repo (`<devspace>/repos/<name>`): the items put off in that repo.
- In any other folder of a workspace (such as `herdr-config`): that space, the first folder under the workspace root, with its subfolders.

A linked worktree counts as its repository: an item put off there belongs to the repository. An item's
`origin.home`, when set, says where it belongs in place of the folder it was put off in.

## How Claude Code uses it

- `~/bin/board` (Git Bash) and `~/bin/board.cmd` run `node board.mjs`.
- The global `~/.claude/settings.json` has async hooks (`SessionStart`, `PreToolUse`, `Stop`, `SessionEnd`) that run `node board.mjs hook`, and sync hooks (`UserPromptSubmit`, `PreToolUse`, `Stop`) that run `node board.mjs gate`.
- The global `~/.claude/CLAUDE.md` tells Claude when and how to call `board`.

## Test

```bash
node --test test/*.test.mjs
```
