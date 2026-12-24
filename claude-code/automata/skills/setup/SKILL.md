---
name: setup
description: Configure which models automata uses per role and at what reasoning budget. Detects your available models and writes automata's model config, which overrides the skill defaults. Use for /aa:setup, "configure automata models", "automata budget", or changing automata's model choices.
disable-model-invocation: true
---

# Setup automata

Write [`<aa>/config/models.md`](../../config/models.md), the file automata's skills read when they pick a model for a role. Never write it under `~/.claude/rules/`, which loads in every session, work repos included.

## Steps

### 1. Detect available models

Read the `model` and `effort` values the `Agent` tool schema accepts in this session. That is the dependable source for internal seats. If you cannot read them, ask the user to paste the values they have access to. For external seats, check that `hc` and `copilot` are on the PATH, then confirm each `copilot:<id>` with one call, `copilot --model <id> --available-tools -s -p "Reply OK."`, which fails when the id is not available. Never write a model or effort you have not confirmed is accepted. The alias `inherit` is always valid even though it is not a detected value.

### 2. Load current state

The default role-to-model mapping is the file shape shown in step 5 below. If `<aa>/config/models.md` already exists, read it and treat its `# budget` line and its role values as the current choices. Otherwise start from those defaults. A line whose role is not in step 5 is from a retired role. Drop it.

### 3. Budget, map, and confirm

**(a) Ask for a budget.** Prefer `AskUserQuestion` over free text. Offer these three options with these exact labels, and name the current budget when the file records one. With no file, say that `large` matches the skill defaults.

- `large — xhigh reasoning`
- `medium — high reasoning`
- `small — medium reasoning`

**(b) Apply it.** Build the working table from the skill defaults, and on a re-run keep any role you changed by model, list, or alias (`inherit`). Each role has a target effort, which is its default's effort moved by the budget. `large` keeps it, `medium` lowers it one step, and `small` lowers it two steps, on the ladder `xhigh` > `high` > `medium` > `low`. No role runs above `xhigh`, and a target at the bottom of the ladder stays there. Most defaults are at `xhigh`, and each budget label names where those land. Set the effort of every `<model> <effort>` entry in the role, panel entries included, to the role's target. If the `Agent` schema does not accept that effort, use the highest accepted effort at or below the target, else mark the role as needing a choice. `inherit` does not change. So `medium` turns `opus xhigh` into `opus high` and `opus high` into `opus medium`, and `small` turns them into `opus medium` and `opus low`.

**(c) Show the roles and confirm.** Show every role with its value, marking any model or effort not in the detected set as needing a choice. Also list each line step 2 dropped. Ask whether to accept as-is or change specific roles, offering the detected models at `xhigh` or below plus `inherit` (this role runs on the session model) as the options. Prefer `AskUserQuestion` over free text. For panel roles (arena runners, interrogate reviewers) the value is a list, and one subagent runs per entry, alias entries included, so the list length sets the count. `arena cross-judge` and `skill eval judge` each run one judge. Their value is a pool: the judge is the first entry from another vendor than the session, so keep at least one external entry and one internal entry in each pool. See [`external-seats.md`](../mode/references/external-seats.md) for vendors and launch. `swarm workers` is the default model for every worker unless a race or comparison assigns another model per arm.

### 4. Validate

Every model and effort written must be in the detected set, with the effort at `xhigh` or below. `inherit` always passes. If a chosen value is not available, stop and ask again.

### 5. Write the file

Write `<aa>/config/models.md` with the header lines below, a `# budget` line with the chosen label and the effort that label names, and one line per role, using the same labels aa:mode uses. Overwrite the whole file so re-runs stay idempotent. Shape:

```
# automata model configuration

One line per role: `<model> <effort>`, or a comma-separated list for a panel (one subagent per entry).
`<model>` is one of `opus`, `sonnet`, `haiku`, `fable`, or `copilot:<id>` for a model that GitHub Copilot CLI runs, such as `copilot:gpt-6.3-astra`. `<effort>` is one of `low`, `medium`, `high`, `xhigh`; no role runs above `xhigh`.
A judge role (`arena cross-judge`, `skill eval judge`) holds a pool: one judge runs, the first entry from another vendor than the session.
`inherit` runs the role on the session model: omit `model` and `effort` on the `Agent` call.
Delete a line to fall back to the skill's default. `/aa:setup` rewrites this file.

# budget: large (xhigh)
feature, refactoring: opus xhigh
bug-fix: opus xhigh
perf-issue: opus xhigh
hillclimb: opus xhigh
judgment and prose: opus xhigh
trivial edits: opus high
arena runners: fable high, opus high, copilot:gpt-6.3-astra high
arena cross-judge: copilot:gpt-6.3-astra high, fable high
swarm workers: opus high
interrogate reviewers: opus high, copilot:gpt-6.3-astra high, copilot:gpt-6.2-sol high
skill eval judge: copilot:gpt-6.3-astra high, opus high
```

### 6. Confirm

Tell the user the file was written. Skills read it each time they pick a model, so it applies from the next pick on. Re-running this skill updates it.

### 7. Offer a verification skill (optional)

Check whether the project has a way to drive the real app for proof (a `verify-*` skill, or an existing harness). If not, offer once: "want a project-local verification skill, so agents can drive the app the way a user does and prove changes work? I can generate one with /aa:create-verification-skill." On yes, read [the create-verification-skill skill](../create-verification-skill/SKILL.md) and follow it. On no, move on without pushing.

### 8. Offer a formal verification skill (optional)

Check whether the project already has a formal verification skill (a project skill that runs a model checker, a proof, or another verifier against the code). If not, offer once: "want a formal verification skill, so agents can prove a key property of your code holds in every case in scope, not only the cases tests reach? I can generate one with /aa:create-formal-verification-skill." On yes, read [the create-formal-verification-skill skill](../create-formal-verification-skill/SKILL.md) and follow it. On no, move on without pushing.
