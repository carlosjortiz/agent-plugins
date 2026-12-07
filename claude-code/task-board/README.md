# task-board

A Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview.md): a pane on the right with three rounded boxes that fill it from top to bottom: Current session (30% of the height), Pending (30%) and Sessions here (40%). The pane opens when the session starts, at about 15% of the terminal width in fullscreen, with the transcript's background. Each box has its title in its top border and its own scroll: the wheel moves only the box under the pointer, and `↑ n` / `↓ n more` in the bottom border say what is hidden.

```
╭ Current session  Mod de tareas · 1/3 ╮
│ ✔ Read the mods docs  2m 10s         │
│ ◉ Write register.js  45s             │
│   coding · editing register.js       │
│   (press) 3 modified · 1 added · +120 −14
│ ○ Write tests                        │
╰──────────────────────────────────────╯
╭ Pending  repo api ───────────────────╮
│ Put something off for later ⏎ add    │
│ ▪ Fix the login timeout  P7K2        │
│   from Login work · 2d ago           │
│   [Work on it here] [Open its session] [Done]
╰──────────────────────────────────────╯
╭ Sessions here  12 in this folder ────╮
│ ◆ Mod de tareas                      │
│   1/3 tasks · this session           │
│                                      │
│ ◇ Backup de MongoDB                  │
│   closed 2d ago                      │
│   [Resume here] [Open in new tab] [Delete]
╰──────────────────────────────────────╯
```

## The three boxes

- **Current session**: this session's plan, each task with its id (`T1`, `T2`...). Press a task to see its detail, its git changes (files modified, files added, lines `+`/`−` since the task started) and its tool calls.
- **Pending in <name>**: one global list of work put off for later, where `<name>` is the repo, the devspace or the workspace it covers. It does not hold the tasks of other sessions. An item enters it when Claude puts work off with `defer`, for example when you say "leave this for later". An item stays until someone takes it or marks it done. When the list is empty, the box says so in one line.

  Each item keeps where it came from: the session, its folder and a short context. The box shows that origin only when you expand the item, so you can open that session to read the full context. Which items show depends on where this session runs:
  - in a code repo (`<devspace>/repos/<name>`): the items put off in that repo;
  - in a devspace (a folder named `*-devspace`, or with `.claude/devspace.config.json`): the items of the devspace and of its repos;
  - anywhere else: every item of the workspace, from herdr's workspaces (`~/.config/herdr-app/shared.json`).

  An item has three actions. **Work on it here** moves it into this board and writes it into the prompt. **Open its session** resumes the session it came from. **Done** closes it.
- **Sessions here**: every interactive session opened from this exact folder. This session is always first, and the others follow by start date, newest first, so a session that works never jumps. `claude -p` runs are left out. Each session is a two-line card with a blank row between cards: its name (the name you set, else the AI title, else its last prompt), then its progress and state. Diamonds mark the state, so sessions never look like the task circles: `◆` this session, `◈` open, `◇` closed. Tasks and pending items are cards too, so the selection bar looks the same in the three boxes.

One line above the prompt shows the current task, its phase and what Claude runs now. Press it, or type `/board`, to open the pane with the keyboard.

## The `board` tool

Claude changes the board with small operations, like a CLI, and never rewrites the whole list. One call can hold several operations. One bad operation cancels the whole call, and the answer says which one and why.

| Operation | Fields | What it does |
| --- | --- | --- |
| `add` | `title`, `status?`, `phase?`, `detail?`, `before?` | Adds a task and answers its id. A title that is already open answers the existing id, so a retry adds nothing. |
| `update` | `id`, `status?`, `phase?`, `detail?`, `note?`, `title?` | Changes only the fields sent. |
| `remove` | `id` | Removes a task. Ids are never reused. |
| `goal` | `goal` | Sets the one-line goal. |
| `list` | `scope`: `mine` or `pending` | Lists this board, or the pending items in scope with ids like `P7K2`. |
| `defer` | `id?`, `title?`, `detail?` | Puts work off: a task of this board (it leaves the board) or a new item. `detail` holds the context for a later session. The same title from the same session answers the existing id. |
| `take` | `id` (`P...`) | Moves a pending item into this board. |
| `resolve` | `id` (`P...`) | Closes a pending item. |

Every answer ends with the board, so Claude always knows the ids.

## Keys

- The vertical line at the left of the pane is the edge of the dock. Claude Code draws it, and the mods API has no option to hide it or change its color.

- `Tab` or the arrows move between rows. `Enter` presses one. `Esc` goes back to the prompt.
- `ctrl+x` then `x` closes the pane. `ctrl+x` then an arrow resizes it. A size you set this way wins over the 15%, in this session and the next ones.
- A pane that the mod opens by itself shows only in a terminal of at least 144 columns, or 110 after you opened it once with `/board`.

## Data

- Each session keeps one record in the mod's `$.store` (`~/.claude/plugins/store/`), under `board:<session id>`: its folder, name, goal and tasks. A session writes only its own record, and each write replaces it, so the same board sent twice gives the same record.
- Running sessions come from Claude Code's `~/.claude/sessions/<pid>.json`. Session names come from the transcripts in `~/.claude/projects/<folder>/` (the name you set, else the AI title).
- Each pending item is its own key, `pending:<id>`, so sessions never overwrite each other's items. Items stay until someone takes them or marks them done.
- The boxes refresh every 3 seconds. Board records older than 30 days are deleted.
- Git numbers come from `git diff` of each working copy the task touched, measured from a snapshot taken when the task started. Changes that another program makes in the same copy during the task count too.

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes `--plugin-dir` for every folder in `D:\personal\agent-plugins\claude-code`, under the own roots only. In such a session, an edit to a file in `hooks/` hot-reloads at the end of the turn.

## Develop

Run from this folder:

```bash
claude plugin validate .
claude plugin test
```

`hooks/model.js` holds the pure logic, `hooks/view.js` draws the boxes, and `hooks/register.js` connects them to Claude Code.
