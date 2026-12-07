# task-board

A Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview.md): a pane on the right with three rounded boxes. It opens when the session starts, at about 15% of the terminal width in fullscreen, with the transcript's background.

```
╭ Current session  Mod de tareas · 1/3 ╮
│ ✔ Read the mods docs  2m 10s         │
│ ◉ Write register.js  45s             │
│   coding · editing register.js       │
│   (press) 3 modified · 1 added · +120 −14
│ ○ Write tests                        │
╰──────────────────────────────────────╯
╭ Pending  repo api ───────────────────╮
│ Backup de MongoDB · 2d ago           │
│ ○ Add the endpoint                   │
│   [Work on it here] [Open its session] [Dismiss]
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

- **Current session**: this session's plan. Claude sends it through the `board` tool (`mcp__task-board__board`). Press a task to see its detail, its git changes (files modified, files added, lines `+`/`−` since the task started) and its tool calls.
- **Pending**: tasks that closed sessions left `pending`, `in_progress` or `blocked`. Which sessions count depends on where this session runs:
  - in a code repo (`<devspace>/repos/<name>`): that repo only;
  - in a devspace (a folder named `*-devspace`, or with `.claude/devspace.config.json`): the devspace and its repos;
  - anywhere else: the whole workspace, from herdr's workspaces (`~/.config/herdr-app/shared.json`).

  A pending task has three actions. **Work on it here** writes it into the prompt. **Open its session** resumes that session. **Dismiss** hides the task.
- **Sessions here**: every session opened from this exact folder, newest first. Each session is a two-line card with a blank row between cards: its name, then its progress and state. Diamonds mark the state, so sessions never look like the task circles: `◆` working, `◈` open, `◇` closed. A closed session has three actions. **Resume here** loads it in this view. **Open in new tab** opens a herdr tab (or a Windows Terminal tab outside herdr) that runs `claude --resume <id>`. **Delete** removes its transcript, after you confirm.

One line above the prompt shows the current task, its phase and what Claude runs now. Press it, or type `/board`, to open the pane with the keyboard.

## Keys

- `Tab` or the arrows move between rows. `Enter` presses one. `Esc` goes back to the prompt.
- `ctrl+x` then `x` closes the pane. `ctrl+x` then an arrow resizes it. A size you set this way wins over the 15%, in this session and the next ones.
- A pane that the mod opens by itself shows only in a terminal of at least 144 columns, or 110 after you opened it once with `/board`.

## Data

- Each session keeps one record in the mod's `$.store` (`~/.claude/plugins/store/`), under `board:<session id>`: its folder, name, goal and tasks. A session writes only its own record, and each write replaces it, so the same board sent twice gives the same record.
- Running sessions come from Claude Code's `~/.claude/sessions/<pid>.json`. Session names come from the transcripts in `~/.claude/projects/<folder>/` (the name you set, else the AI title).
- The boxes refresh every 3 seconds. Records older than 30 days are deleted.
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
