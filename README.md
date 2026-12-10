# agent-plugins

Personal plugins and tools for coding agents.

| Folder | Agent | What it does |
| --- | --- | --- |
| [claude-code/automata](claude-code/automata/README.md) | Claude Code | `aa:mode` working style, playbooks and agents (fork of pstack) |
| [claude-code/quick-peek-herdr](claude-code/quick-peek-herdr/README.md) | Claude Code | Paths in replies become links; a click opens the file in Herdr's preview (fork of midudev's quick-peek) |
| [board](board/README.md) | Any (Claude Code today) | Task board CLI. Agents write their steps and put-off work to plain files, and herdr's Tasks tab shows them. |

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes one `--plugin-dir` for each folder in `claude-code/`, only under `D:\personal`, `D:\businet` and `D:\bitallink`. A new plugin folder loads in the next session with no other change.

`board` is not a plugin: Claude Code reaches it through `~/bin/board`, hooks in the global `~/.claude/settings.json` and a rule in the global `~/.claude/CLAUDE.md`, so it works in every root, `D:\work` included.
