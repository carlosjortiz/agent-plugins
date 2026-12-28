# board

A task board for coding agents. It keeps the tasks of each place (work put off, issues, features) and what each open session does, and herdr's anchor tab (`D:\personal\herdr-config\mods\space-anchor`) shows them. It needs Node 24 for `node:sqlite`.

```
Claude Code ──hooks (each tool call)──┐
            ──Bash: board defer / take…┼─▶ board.mjs ─▶ ~/.agent-board/board.db ─▶ herdr: anchor tab
```

## Commands

The session comes from `$CLAUDE_CODE_SESSION_ID`, or `--session <id>`. `board help` prints this list.

| Command | What it does |
| --- | --- |
| `board goal "<text>" [--same]` | Each goal is a group of steps, one per request. A new goal opens a new group once the current one has steps. `--same` only renames the current group. A group made while the session holds an open task (todo, progress or review) works for that task. |
| `board add "<title>" [--status s] [--phase p] [--detail d] [--before 12] [--group 11]` | Adds a step to the current group (or to `--group`) and prints its id. A title that is already open answers its id, so a retry adds nothing. |
| `board update 12 [--status s] [--phase p] [--detail d] [--note n] [--title t]` | Changes only the fields given. |
| `board start 12 [--phase p]`, `board done 12 [--detail d]`, `board block 12 --note n`, `board fail 12 --note n` | Shortcuts for the usual status changes. |
| `board remove 12`, `board list` | Removes a step. Prints the board. |
| `board defer [12] [--title t] [--detail d]` | Puts work off for later: a step of this board (it leaves the board) or a new item. `detail` holds the context a later session needs. |
| `board pending`, `board take 1289`, `board resolve 1289` | Lists the backlog in scope. `take` takes one item for this session: the item moves to todo, and a step for it joins the current group when that group has no step yet, else a new group named after the task. That group works for the task. `take` prints `took #1289 as #1290`. `resolve` marks one item done. |
| `board delete 1289 [--any]` | Deletes a task for good, with its history: for one made by mistake, where `resolve` says it was done. Its GitHub issue stays as it is. `--any` finds it in any place, not only the session's. |
| `board discard 1289 [--reason "<why>"] [--any]` | Ends a task that won't be done: it leaves the board's columns and keeps its reason. Its issue, pull request and worktree stay as they are. `board stage 1289 <stage>` brings it back. |
| `board automation new --prompt "<text>" --at "09:00" [--every once\|hour\|day\|weekdays\|week] [--title t] [--cwd <dir>] [--model opus] [--notify false] [--silent true] [--browser true] [--keep-open true]` | Makes an automation: a prompt an agent runs by itself in that folder. herdr starts it and shows its answers (the Automations view), with a notification when one is ready unless `--notify false`. `--silent`: its answer waits for nobody unless it failed or needs the person. `--browser`: it uses Zen, so one such run goes at a time. `--keep-open`: its session stays open when the run is done, to go on with the agent; herdr closes it otherwise. |
| `board automation list`, `edit 14`, `pause 14`, `resume 14`, `delete 14`, `review <run> [--undo]` | Lists and changes automations (`edit` takes the flags of `new`); `review` marks a run's answer as read. |
| `board automations` | Every automation and run as JSON. A run's answer is its session's last message, caught by the `Stop` hook; the agent ends it with `AUTOMATION: done`, `needs-you` or `failed` (lib/automations.js). |
| `board tasks` | Lists every task in scope with its stage, issue, pull request and pause. |
| `board task --from-session [--title t]` | Makes this session's work a task of its own, in progress: the current goal unless titled. The current group works for the task. |
| `board pause 1289 --reason "<why>"`, `board resume 1289` | Pauses a task in progress, only when the person says so and why (it waits on someone else's decision, or on another task); the anchor shows the reason. resume clears it. An agent that stopped to wait for an answer is not a paused task. |
| `board stage 1289 <stage>`, `board link 1289 [--issue 12] [--pr 57] [--branch feat/x]` | Sets a task's stage by hand; links its issue, pull request or the branch it will be worked on. |
| `board place 1289 <dir>` | Moves a task to the folder where its work continues, with or without a session there. |
| `board ops '<json>'` | Runs a list of operations in one call. One bad operation changes nothing. |
| `board hook` | Reads a Claude Code hook event on stdin and records the live activity. The session's first edit or shell command moves the tasks it took to progress; `Stop` ends the turn. |
| `board gate` | The sync hook on `UserPromptSubmit`. It refuses nothing. A session with no open task gets its branch's task: it takes the one linked to the branch or to the issue the branch names (`feat/42-x`, `story/7`) while it waits (in backlog, or in todo with no session, as herdr's Create task button leaves it), or makes one for that issue, in todo; never one another session works on, from this repository or from its devspace when the task is placed here (`board place`), nor again one this session closed. It also starts a task that waits for the prompt's command, and opens the turn the anchor's agent cards follow. |
| `board view --cwd <dir> [--terminal <id>]` | Prints a session's board, the backlog in scope and the folder's sessions as JSON (the anchor's session search and the Changes panel read it). The sessions are Claude Code's, then Codex's, Copilot's and pi's (`lib/agent-sessions.js`), each with `agent` (its herdr program key) and `resume` (the arguments that reopen it with that agent's CLI). Only Claude's and Copilot's say whether they run now. |
| `board agents --cwd <dir>...` | Prints the place's tasks (done ones for a week) and its open Claude sessions, each with the task it works on, as JSON (the anchor tab's board). Each task has `steps: { done, total }`, counted over every group that works for it. Starts `board refresh-tasks` in the background at most once a minute. |
| `board serve [--port 47913]` | Answers `/view` and `/agents` over HTTP on 127.0.0.1 with what those commands print, and `/wait?since=<version>`, a long poll that ends when the board changes. See [The server](#the-server). |
| `board refresh-tasks` | Asks gh and git where each open task stands: an open pull request puts it in review, a merged one in done, and so does a worktree branch merged into its base without one. An issue closed with no pull request, or with its pull request closed too, ends the task: closed as completed in done, as not planned or a duplicate in discarded. A pull request closed while its issue is open moves nothing: the anchor's card asks. A pull request merged for a task taken in a linked worktree runs `onMerged` (below). Then it mirrors the moved tasks to their GitHub projects (below). |
| `board session-delete <id> --cwd <dir>` | Deletes a closed Claude session's transcript and board. |

Phases: `planning`, `researching`, `coding`, `testing`, `reviewing`, `documenting`, `waiting`.

## Ids

Groups, steps and tasks take their ids from one sequence that every session shares, so a number names one thing: `1287` is a group, a step or a task, never two of them. The JSON gives ids as digit strings (`"1287"`). Text shows them as `#1287`. Commands take `1287` or `#1287`. In a shell, `#` starts a comment, so write `1287` or quote `"#1287"`. Anything else, such as `TA1`, gets an error.

## Files

Everything lives under `~/.agent-board/`, or under `$AGENT_BOARD_HOME` when it is set.

- `board.db`: one SQLite database for every session, with these tables:
  - `sessions`: one row per Claude session, with its folder, its herdr terminal (`$HC_TERMINAL_ID`), its transcript, its live activity, and its current turn for the gate.
  - `requests`: the groups. Each one belongs to a session. `task_id` is the task it works for.
  - `steps`: each step's group, session, status, phase, detail, note, times, tool calls (`ops`), git numbers (`git`), and place on the board (`position`).
  - `tasks`: one row per task, from the moment it is put off: the session it came from, its stage, the session that took it with its repository, branch, base and starting commit, its issue, pull request and pause.
  - `task_events`: each task's stage history, one row per change, with `task_id`, `at`, `from_stage` (null when the task was made), `to_stage`, and `by` (`cli`, `hook`, `refresh` or `mirror`; `migrate` on rows from the JSON store).
  - `meta`: `next_id`, the next number of the id sequence.
- `cache/`: titles read from Claude's transcripts, so each transcript is read once, the time of the last `refresh-tasks`, and the merged tasks whose `onMerged` has not succeeded yet.
- `config.json` (optional): `{ "onMerged": ["node", "<script>"] }`, a command `refresh-tasks` runs when the pull request of a task taken in a linked worktree merges: `<command> <session folder> --task <id> --branch <branch> --pr <number>`. A run that exits non-zero is tried again at every refresh, for a week. herdr's `scripts/worktree-close.mjs` is one: it closes the worktree's space and removes the checkout.

`board view` deletes a session untouched for 30 days, with its groups and steps, and a task done or discarded over 30 days ago.

To read a task's stage history, run this from the `board` folder:

```bash
node -e "import('./lib/store.js').then((s) => console.log(s.taskHistory(s.openStore(), '1289')))"
```

## Writes and reads

Each write runs in a `BEGIN IMMEDIATE` transaction, so writers from many sessions take turns. A hook writes on every tool call. A writer that finds the database busy waits up to 5 s. Git and transcript reads run outside the transaction, so no session waits on another session's git.

The database uses SQLite's rollback journal, not WAL. A WAL reader changes `board.db-shm` on every read. A herdr panel watches this folder while the server is down and reads it again on any change, so WAL would keep it reading. With the rollback journal, a read changes no file.

The first process that opens the store creates the tables, or brings a store of schema 1 to schema 2, in one transaction that also sets the schema version. A process that starts at the same time waits for that transaction and finds the work done. Schema 2 gives each task of schema 1 (an id such as `P7K2`) the next number of the sequence, in the order the tasks were made, and the requests, stage history and step notes (`from pending #1289`) that name it follow. It also drops the ids that groups and steps had in the JSON store before the database.

## The server

Each `board view` or `board agents` starts node: 190 to 700 ms a read, measured. The herdr panels read about once a second while they show. `board serve` keeps the store open in one process and answers the same reads in 4 to 9 ms. It also says when the board changes: `/wait` ends when SQLite's `data_version` moves (another process committed) or Claude's `sessions` folder changes. It checks for changes every 250 ms.

The server only reads. The CLI and the hooks keep writing to the database themselves.

The herdr mods start it in herdr-core as the terminal `board-server` (`hc run --bg --no-parent --rm`) when a read finds no server, and read through the CLI until it answers. The server exits when its own code changes, so the next read starts the new code.

## A task's life

```
defer ─▶ backlog ─take─▶ todo ─first edit──▶ progress ─PR open─▶ review ─PR merged─▶ done
            issue branch ─gate─┘                │ pause --reason / resume        (or the worktree branch merged into its base)
any of them ─discard, or its issue closed as not planned─▶ discarded ─stage─▶ back
```

A task in todo moves to progress at its session's first edit or shell command (other than `board`), or when a step of it starts. Each stage change adds a row to `task_events`. The anchor tab shows every stage, and above it the open agents that work on no task.

## Scope of the pending list

Each level shows its own items and the items of everything inside it.

- At a workspace root (from herdr's workspaces): the whole workspace.
- In a devspace (a folder named `*-devspace`, or whose `.space/config.json` says `"kind": "devspace"`): the devspace and its repos.
- In a code repo (`<devspace>/repos/<name>`): the items put off in that repo.
- In any other folder of a workspace (such as `herdr-config`): that space, the first folder under the workspace root, with its subfolders.

A linked worktree counts as its repository: an item put off there belongs to the repository. An item's
`origin.home`, when set, says where it belongs in place of the folder it was put off in.

## How Claude Code uses it

- `~/bin/board` (Git Bash) and `~/bin/board.cmd` run `node board.mjs`.
- The global `~/.claude/settings.json` has async hooks (`SessionStart`, `PreToolUse`, `Stop`, `SessionEnd`) that run `node board.mjs hook`, and one sync hook (`UserPromptSubmit`) that runs `node board.mjs gate`.
- The global `~/.claude/CLAUDE.md` tells Claude when to call `board`: for tasks only. Nothing asks an agent to write its steps; the step commands stay for an agent that wants them.

## Test

```bash
node --test test/*.test.mjs
```

## GitHub project mirror

One way, board to GitHub (`lib/mirror.js`): a task linked to an issue sets that issue's project item to its
column, adding the issue to the project when it is not there. The project comes from the `tasks` section of `.space/config.json`
(`project`, nearest first) or the first `.space/config.json` above the task's folder that names one; the column map
from that `tasks` section: `sync: { field, stages: { backlog, todo, progress, review, done, discarded } }`;
a stage it leaves out sends nothing. `refresh-tasks`
sends each task whose stage moved since it was last sent (`mirrored`), and a stage change of an issue's task
starts a refresh right away. What changes on GitHub stays there; tasks with no issue stay on the board.
