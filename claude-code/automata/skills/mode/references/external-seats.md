# External seats

Use this reference when a role's line in `<aa>/config/models.md` has an entry that starts with `copilot:`, such as `copilot:gpt-6.3-astra high`. That entry is an external seat: a model from another vendor, which the `Agent` tool cannot run. It runs in GitHub Copilot CLI, in a herdr terminal that is a child of this session.

Every other entry (`opus`, `sonnet`, `haiku`, `fable`, `inherit`) is an internal seat. It runs as an `Agent` subagent, the way the calling skill says.

## Vendors

A seat's vendor decides which judge can score it.

- `opus`, `sonnet`, `haiku`, `fable` and `inherit`: Anthropic. Fable counts as Anthropic.
- `copilot:gpt-*`: OpenAI.
- Any other `copilot:<id>`: the vendor its id names.

The session's vendor is the vendor of the model that runs this chat. In Claude Code that is Anthropic.

## Judge pools

A judge role (`arena cross-judge`, `skill eval judge`) holds a pool, not a panel. One judge runs. Take the first entry of the pool whose vendor is not the session's vendor and that you can launch. If no entry qualifies, take the first entry and say that the judge shares the session's vendor.

## Launch an external seat

1. Give the seat its own output folder, `<out>`. Write its brief to `<out>/brief.md`. The brief is the text an internal seat would get. Its first line is `Read <path>/worker.md before anything else.`, with `<path>` the absolute path of the `mode` skill's folder. Its last line is `Write your report to <out>/report.md.`, with the absolute path.
2. Start it from the directory the seat works in: its own git worktree when it writes code, the repository otherwise.

   ```
   hc run --bg --name <role>-<n> --cwd <dir> -- copilot --model <id> --reasoning-effort <effort> --allow-all-tools --deny-tool 'shell(git push)' --no-ask-user -s -p "Read <out>/brief.md and do what it says."
   ```

   `<id>` is the entry without the `copilot:` prefix. `<role>-<n>` is unique among live terminals, at most 32 characters of `a-z 0-9 - _`. Keep the prompt to that one sentence, so nothing in the brief has to survive shell quoting.
3. Start every seat of the panel before you wait for any. Then wait with `hc wait --children all`.
4. Read `<out>/report.md`. A seat that exits with a non-zero code or leaves no report is a dropout. Handle it the way the calling skill handles a dropout.
5. A seat told not to edit files can still edit them. Check `git status` in its directory afterward, as for an internal read-only seat.
6. Remove each finished terminal with `hc rm <role>-<n>`.

If Copilot CLI rejects the effort, use the nearest lower level it accepts and say so. If `hc` or `copilot` is missing, drop the seat, keep at least two runners in a panel, and say so.

Verified once with `gpt-6.3-astra` at `high` on Copilot CLI 1.0.129: the seat started as a child of the session, exited with code 0, and left its report.
