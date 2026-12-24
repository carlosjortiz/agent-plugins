# Removed from upstream: alternatives to evaluate

The Claude Code port (commit `8786f88`) removed the pstack pieces that only work in Cursor. Each one did a job automata still needs or may need. Find a Claude Code replacement, evaluate it, then record the decision here.

Candidates are ideas, not verified. Mark each row's status as `todo`, `evaluating`, `adopted` or `dropped`, and link the decision.

| Removed | What it did upstream | Candidates | Status |
|---|---|---|---|
| `/deslop` (cursor-team-kit) | Strip AI-written slop from code before commit and review | A code-slop pass built from `unslop` + `no-comments`; a custom `deslop` skill with lint rules from `correct` | todo |
| `control-ui` / `control-cli` (cursor-team-kit) | Drive and inspect the real app (browser, IDE, Electron, CLI) through CDP or a terminal harness, with screenshots, a11y snapshots, logs and traces | Playwright harness per project (as in `pulso-e2e`); Bombadil for property-based fuzzing; the `claude-in-chrome` MCP; the `orca-computer-use` skill | todo |
| Bugbot | Automated PR review bot whose threads the `babysit` playbook triaged | Claude Code `/code-review`; GitHub Copilot review; CodeRabbit; a review agent on a GitHub Action | todo |
| Cursor Custom Modes | Keep `/poteto-mode` active across every turn of a chat | A `SessionStart` hook that injects the mode; a line in the personal `CLAUDE.md`; an output style | by command: the user types `/aa:mode` in the sessions that need it, so a session pays for the mode file only when it uses it |
| Cursor cloud agents | Run workers on remote VMs that survive the laptop closing | `Agent` with `isolation: "remote"`; herdr machines (`hc machine`); GitHub Actions running `claude -p` | todo |
| Cursor Automations (benny pack) | Slack-triggered issue triage and reproduce-and-fix runs, plus scheduled routines | GitHub Actions + `claude -p`; Claude Code scheduled triggers (`CronCreate`, `RemoteTrigger`); herdr | todo |
| Cross-vendor models (Gemini seat, cross-vendor judge) | A third model family in review panels and an independent judge | GitHub Copilot CLI runs the external seats (`copilot:<id>` entries in `config/models.md`) in herdr terminals that are children of the session | adopted: `skills/mode/references/external-seats.md` |
| `make-bot-ui` | A local page whose buttons wake a Grok Bot through a Cursor webhook routine | Only if a bot UI is needed: a local page calling `claude -p` or a scheduled trigger | todo |
| Cursor's built-in `create-skill` | Scaffold a new skill | The `skill-creator` skill; writing `SKILL.md` directly (what `automate-me` and `authoring-a-skill` now do) | todo |
| Cursor's `/visualize` | Render charts and diagrams for catch-ups | The `Artifact` tool with the `dataviz` and `artifact-diagramming` skills; Mermaid in replies | `ketchup` no longer names it: it asks for a Mermaid diagram or a chart, with no fixed tool |
