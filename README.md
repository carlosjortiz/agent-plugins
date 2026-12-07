# agent-plugins

Personal plugins for coding agents. One folder per agent, one subfolder per plugin.

| Plugin | Agent | What it does |
| --- | --- | --- |
| [automata](claude-code/automata/README.md) | Claude Code | `aa:mode` working style, playbooks and agents (fork of pstack) |
| [task-board](claude-code/task-board/README.md) | Claude Code | Mod: side pane with this session's tasks, a global list of work put off for later, and the sessions of this folder |

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes one `--plugin-dir` for each folder in `claude-code/`, only under `D:\personal`, `D:\businet` and `D:\bitallink`. A new plugin folder loads in the next session with no other change.
