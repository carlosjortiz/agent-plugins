# agent-plugins

Personal plugins and tools for coding agents.

| Folder | Agent | What it does |
| --- | --- | --- |
| [claude-code/automata](claude-code/automata/README.md) | Claude Code | `aa:mode` working style, playbooks and agents (fork of pstack) |
| [claude-code/quick-peek-herdr](claude-code/quick-peek-herdr/README.md) | Claude Code | Paths in replies become links; a click opens the file in Herdr's preview (fork of midudev's quick-peek) |
| [board](board/README.md) | Any (Claude Code today) | Task board CLI. Agents write their steps and put-off work to plain files, and herdr's Tasks tab shows them. |
| [output-styles](output-styles/) | Claude Code | `automata.md`: the reply style (short and precise, evidence first, decisions in a block, questions in plain text). `~/.claude/output-styles/automata.md` is a file symlink to it (`mklink`), and `outputStyle` in the global settings selects it. |
| [hooks](hooks/) | Any (Claude Code today) | Hook scripts shared by every agent. `session-place.js`: at session start, says whether the folder is a workspace, a devspace or a repo, and where the CodeGraph indexes are (from the kinds herdr keeps for its spaces) |

## Load

The skill-scope launcher (`D:\personal\py-script-tools\skill-scope\claude.ps1`) passes `--plugin-dir` for `claude-code/automata` in every folder, and for every other folder in `claude-code/` only under `D:\personal`, `D:\businet` and `D:\bitallink`. A new plugin folder loads in the next session with no other change.

`board` is not a plugin: Claude Code reaches it through `~/bin/board`, hooks in the global `~/.claude/settings.json` and the `task-board` skill, so it works in every root, `D:\work` included.

`hooks/` holds plain scripts, not plugins: each agent calls them from its own hook settings (Claude Code: `SessionStart` in the global `~/.claude/settings.json`).

`hooks/copilot/` holds GitHub Copilot CLI hook files, each linked into `~/.copilot/hooks/` with a file symlink (`mklink`). `secret-files.json` runs `envs guard` (`D:\personal\py-script-tools\envs`) before every tool call, the same command Claude Code runs from the `PreToolUse` entry of the global `~/.claude/settings.json`: one guard that refuses direct reads of secret config files in both agents.
