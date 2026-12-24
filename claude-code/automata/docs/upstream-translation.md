# Translating upstream pstack to automata

automata's skills are written natively for Claude Code; nothing reads this file at runtime. Use it when porting a change from upstream pstack (see `UPSTREAM.md`): pstack is written in Cursor terms, and every Cursor name in the incoming text is rewritten with the tables below before it lands here.

`<aa>` means the plugin root, the folder that holds `skills/`, `config/` and `docs/`. A skill reaches it from its own base directory, `<aa>/skills/<name>/`, so `<aa>` is two levels up. If a Cursor field has no row, drop it. Never write a field or value the Claude Code tool schema rejects.

## Tools

| Cursor | Claude Code |
| --- | --- |
| `Task` | `Agent` |
| `AskQuestion` | `AskUserQuestion`. In `-p` mode it is absent, so ask in plain text. |
| Open a todolist, or copy steps into the todolist tool | Use `TodoWrite` if the session offers it. Otherwise keep the list in your reply and update it at each phase. |
| Run another pstack skill (`/name` or "the **name** skill") | `Read` `<aa>/skills/<name>/SKILL.md` and follow it. The `Skill` tool refuses most pstack skills. When you tell the user to type it, write `/aa:<name>`. |
| `Grep`, `Glob` | `Bash` with `rg` when the session has no `Grep` or `Glob`. |

## Subagent fields

| Cursor | Claude Code |
| --- | --- |
| `subagent_type: generalPurpose` | `subagent_type: "general-purpose"` |
| `aa:agent`, `comment-sicko` | `aa:agent`, `aa:comment-sicko` |
| The `model:` line in `aa:agent`'s file | It holds a Cursor slug. Pass `model` and `effort` on every `Agent` call that spawns `aa:agent`, mapped with the Models table, so that slug never reaches the API. |
| `readonly: true` | `subagent_type: "Explore"`. It keeps `Bash`, so the brief also says "do not edit files", and you check `git status` afterward. |
| `readonly: false` | `general-purpose`. It keeps the session's MCP servers. |
| `environment: "cloud"` | `isolation: "worktree"`. Name the branch or commit the worker checks out. |
| `environment: "local"` | Omit. |
| `cloud_base_branch: <b>` | Tell the worker to check out `<b>` first. |
| `run_in_background: true` | Omit. Subagents run in the background by default and notify you when they finish. |
| `resume` | Spawn a new agent and paste the earlier result into its brief. |
| `file_attachments` | List the paths in the brief. |

## Models

| Cursor | Claude Code |
| --- | --- |
| `claude-<family>-<version>-<effort>[-fast]`, such as `claude-opus-5-5-xhigh` | `model: "opus"` and `effort: "xhigh"`. `model` takes only `opus`, `sonnet`, `haiku`, `fable`. Drop `-fast`. |
| A `gemini-*` or other non-Claude slug | Omit `model` so the agent runs on the session model, and say so. |
| `auto` or `inherit-parent` | Omit `model`. |
| The `pstack-models.mdc` rule, `~/.cursor/rules/pstack-models.mdc` | `<aa>/config/models.md`. It is never loaded automatically: a skill reads it when it picks a model for a role. If the file or the role's line is missing, use the skill's default. |
| A role value `<model> <effort>`, such as `opus high` | `model: "opus"` and `effort: "high"`. |
| A Gemini seat in a panel default (`gemini-4-neon-xhigh`) | An external seat, `copilot:gpt-6.3-astra high`: a model from another vendor that GitHub Copilot CLI runs in a herdr terminal. See `<aa>/skills/mode/references/external-seats.md`. |
| A cross-vendor judge or reviewer ("a different vendor than the parent") | The `arena cross-judge` or `skill eval judge` pool. One judge runs, the first entry from another vendor than the session. Fable counts as Anthropic for that check. |
| The `arena cross-judge pool` line | The `arena cross-judge` line, which holds the pool. |

## Model defaults

The upstream default slugs map as: `claude-opus-5-5-xhigh-fast` is `opus xhigh`, `claude-opus-5-5-high-fast` is `opus high`, `claude-fable-5-2-high` is `fable high`, `gemini-4-neon-xhigh` is `copilot:gpt-6.3-astra high`. The `interrogate reviewers` panel differs from upstream on purpose: `opus high`, `copilot:gpt-6.3-astra high`, `copilot:gpt-6.2-sol high`. `/aa:setup` writes `<aa>/config/models.md`, never `~/.claude/rules/`, because that folder loads in every session, including work repos.

## Paths

| Cursor | Claude Code |
| --- | --- |
| `.cursor/skills/`, `~/.cursor/skills/` | `.claude/skills/`, `~/.claude/skills/` |
| `~/.cursor/plugins/`, `.cursor-plugin/plugin.json` | `~/.claude/plugins/`, `.claude-plugin/plugin.json` |
| `.cursor/rules/*.mdc`, always-applied rules | `CLAUDE.md`, or `AGENTS.md` when no `CLAUDE.md` exists. Claude Code never reads `.mdc` files. The model rule is the exception. See Models. |
| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | `<aa>/<path>` when that file exists. The plugin ships the skills, `docs/guide/`, and `README.md`. Read the local copy and never fetch it. Give the user the URL when they need a link. |
| Transcripts in `~/.cursor/projects/<slug>/agent-transcripts/` | `~/.claude/projects/<slug>/<session>.jsonl`. The slug is the workspace path with each `/` and `.` changed to `-`, so `/Users/you/proj` is `-Users-you-proj`. The newest `.jsonl` directly in that folder is the current session. Its `<session>/subagents/` folder holds subagent transcripts. Read only this workspace's folder. |

## Cursor-only features

Claude Code has no Cursor Automations, Bugbot, Cursor cloud agents, Custom Modes, or built-in PR tool. When porting, remove a step that only works with one of them, or rewrite it with the Claude Code equivalent below; never leave a step that tells the agent to skip itself at runtime. Claude Code does have `/loop`, so steps that use it stay.

| Cursor | Claude Code |
| --- | --- |
| Cursor Automations: routines, `update_state` routine calls, `api2.cursor.sh/automations` webhooks, routine wakes, and `SendToUser` secret requests | Skip with the line. |
| Bugbot | Bugbot comments on a GitHub PR are ordinary review threads, so triage them with the forge command that the step gives. Skip a step that starts, waits for, or configures Bugbot when the PR has no Bugbot check or comment. |
| Cursor cloud agents | `environment: "cloud"` maps to a worktree, as in Subagent fields. Skip a step that needs the cloud agent itself, such as its dashboard status or its own machine. |
| A built-in PR tool | Use the forge command that the step gives, such as `gh pr create`. That is not a skip, so write no line. |
