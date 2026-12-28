# automata

automata is a Claude Code plugin of engineering workflow skills. Its plugin id is `aa`, so every command is `/aa:<skill>`, such as `/aa:mode`, `/aa:setup` and `/aa:help`.

automata is a fork of [pstack](https://github.com/cursor/plugins/tree/main/pstack) by Lauren Tan (MIT), which was written for the Cursor editor. automata runs in Claude Code. [`UPSTREAM.md`](./UPSTREAM.md) records the upstream version and how to pull changes. [`docs/upstream-translation.md`](./docs/upstream-translation.md) maps Cursor names to Claude Code names for porting. [`docs/removed-upstream.md`](./docs/removed-upstream.md) lists what the port removed.

The goal is less code of higher quality. An agent that verifies its own work can run alone, and several can run in parallel.

## Load

automata is not installed from a marketplace. A launcher starts Claude Code with `--plugin-dir`, in every folder:

```bash
claude --plugin-dir <path to automata>
```

Every skill except `mode` and `recall` is user-invoked only (`disable-model-invocation: true`), so it never loads from your words alone. Claude can invoke those two itself: `mode`, for example, when another session sends it a kickoff, and `recall` when it needs the context of earlier sessions. Their descriptions are in context in every session, and the full text of each loads only when it runs.

## Get started

1. Run [`/aa:setup`](./skills/setup/SKILL.md). Pick a reasoning budget and the model for each role. It writes [`config/models.md`](./config/models.md).
2. Use [`/aa:mode`](./skills/mode/SKILL.md) for any task that needs rigor.

The [guide](./docs/guide/README.md) walks through a first real task, from setup and prompting through verification and overnight runs. When you are stuck, or unsure which skill fits, ask [`/aa:help`](./skills/help/SKILL.md).

The other skills are situational. `/aa:mode` runs them when a step needs them.

## Models

[`config/models.md`](./config/models.md) holds one line per role. Skills read it each time they pick a model. A role with no line, or a missing file, uses the skill's default. `/aa:setup` rewrites the file.

- Claude models (`opus`, `sonnet`, `haiku`, `fable`) run as `Agent` subagents.
- An entry `copilot:<id>` is an external seat: a model from another vendor. It runs in GitHub Copilot CLI, in a herdr terminal that is a child of the session. See [`external-seats.md`](./skills/mode/references/external-seats.md).
- `inherit` runs the role on the session model.

The defaults:

- Code (feature, refactoring, bug fix, perf, hillclimb), prose and judgment run on `opus` at `xhigh`. Trivial edits and swarm workers run on `opus` at `high`. No role runs above `xhigh`.
- Design panels (`arena runners`) run `fable`, `opus` and `copilot:gpt-6.3-astra`, each at `high`.
- Review panels (`interrogate reviewers`) run `opus`, `copilot:gpt-6.3-astra` and `copilot:gpt-6.2-sol`, each at `high`.
- The two judge roles (`arena cross-judge`, `skill eval judge`) each hold a pool. One judge runs: the first entry from another vendor than the session.
- Outside a panel, `fable` runs only when you name it for the task, when a role's line names it, or after two `opus xhigh` runs of the same brief fail their check.

## Usage

Type `/aa:mode` followed by the task. It reads the request, matches one of twenty-two playbooks in [`skills/mode/playbooks/`](./skills/mode/playbooks/), and runs the other skills as the steps need them.

```
/aa:mode this pr has a subtle bug where the scroll drifts every 750ms even when idle. repro
first, then fix and verify.
```

```
/aa:mode i'm going to bed. land the stack even if ci flakes. i want everything merged by
morning.
```

<details>
<summary>The twenty-two playbooks</summary>

| Playbook | For |
|---|---|
| [Investigation](./skills/mode/playbooks/investigation.md) | A read-only question. How does X work, why was Y built this way, are we sure. |
| [Bug fix](./skills/mode/playbooks/bug-fix.md) | Reproduce a defect, root-cause it, and fix with runtime evidence. |
| [Perf issue](./skills/mode/playbooks/perf-issue.md) | Trace a measured slowness and improve it against a baseline. |
| [Hillclimb](./skills/mode/playbooks/hillclimb.md) | Sustained improvement of one metric against a target, looping hypotheses with before/after measurement and one commit per accepted win. |
| [Runtime forensics](./skills/mode/playbooks/runtime-forensics.md) | Diagnose a live symptom (leak, idle-CPU spin, glitch) from instrumentation. |
| [Trace forensics](./skills/mode/playbooks/trace-forensics.md) | Diagnose a captured profiling artifact (cpuprofile, trace, spindump, heap snapshot). |
| [Feature](./skills/mode/playbooks/feature.md) | New or changed behavior, built from a named data shape. |
| [Refactoring](./skills/mode/playbooks/refactoring.md) | A behavior-preserving change to structure or shape. |
| [Prototype](./skills/mode/playbooks/prototype.md) | A throwaway sketch to make a design or behavioral decision cheaply, or to settle an empirical fork by observing it. |
| [Visual parity](./skills/mode/playbooks/visual-parity.md) | Pixel-exact UI equivalence between two implementations. |
| [Authoring a skill](./skills/mode/playbooks/authoring-a-skill.md) | Writing or editing a `SKILL.md`. |
| [Eval](./skills/mode/playbooks/eval.md) | Test how a skill or prompt change affects agent behavior, blinded. |
| [Babysit](./skills/mode/playbooks/babysit.md) | Drive a PR or a stack to merge-ready: conflicts, review threads, CI. It runs only when you ask, and waits for the reviews already requested. It judges each review thread against the linked issue, or against the task's goal, done check and constraints when there is no issue. |
| [Shipping](./skills/mode/playbooks/shipping.md) | Independently verify a green stack, then land the contiguous verified run bottom-up through GitHub by default, or Origin when its CLI resolves the repository. |
| [Autonomous run](./skills/mode/playbooks/autonomous-run.md) | Drive a long task to completion without stopping. |
| [Autopilot-full](./skills/mode/playbooks/autopilot-full.md) | Run independent PRs to merged with one owner per PR. A swarm verifies each code-ready head. |
| [Autopilot-stack](./skills/mode/playbooks/autopilot-stack.md) | Autopilot-full without the merge. Build and verify PRs for the operator to review and land, stacking a PR only on a PR it builds on. |
| [Session pickup](./skills/mode/playbooks/session-pickup.md) | Resume or take over a prior agent's in-flight work. |
| [Pause safely](./skills/mode/playbooks/pause-safely.md) | Suspend in-flight work cleanly so it can be resumed later. |
| [Multi-phase plan](./skills/mode/playbooks/multi-phase-plan.md) | Work that spans phases or stacked PRs. |
| [Worktree cleanup](./skills/mode/playbooks/worktree-cleanup.md) | Reclaim disk by pruning merged or abandoned worktrees and stale iOS simulators, safety-gated. |
| [Opening a PR](./skills/mode/playbooks/opening-a-pr.md) | Open a ready PR from small ordered commits. Invoked at the end of every other playbook. |

</details>

When invoked, `/aa:mode`:

1. Matches the task to a playbook and copies its steps into the todo list.
2. Runs the other skills as the steps need them.
3. Passes its replies through `unslop`.

The full rules live in [`skills/mode/SKILL.md`](./skills/mode/SKILL.md).

Start each new task with `/aa:mode`. Nothing keeps it active across a whole session, so a session pays for the mode file only when it uses it.

`/aa:mode` works with Claude Code's built-in `/loop` command for long runs.

### Kickoff

A message typed by hand needs no structure. When an entry skill hands work to `/aa:mode`, it writes the message with these parts, in this order, and drops the empty ones:

- **Goal.** What is wanted, with the issue or story number.
- **Done.** A check that can pass or fail.
- **Read first.** The issue and the documents the work depends on.
- **Constraints.** What must not change, external dependencies, and what is out of scope.
- **Pauses.** Each point where the run stops and waits for you.

With no Pauses part, the run does not stop before the PR is open. It still pauses for irreversible writes: a force-push to a shared branch, a deploy, data deletion, a customer message.

### Commits and pull requests

The plugin fixes no commit message, PR title or PR body format. A commit uses the session's commit skill when the session lists one, otherwise `git commit`. A pull request uses the session's pull request skill when the session lists one, otherwise `gh pr create`. Every PR opens ready for review, never as a draft.

Opening a PR does not start a babysit. Babysit runs only when you ask for it. When a fix changes what the PR description says, Babysit updates the description.

### Verification

Each application gets one project-local `verify-<app>` skill, in the repository's `.claude/skills/verify-<app>/`. Create it with [`/aa:create-verification-skill`](./skills/create-verification-skill/SKILL.md). Agents use it to drive the real app and prove a change works.

## Skills

`/aa:mode` runs most of these when a step needs them (`why`, `architect`, `arena`, `swarm`, `interrogate`, `unslop`, `no-comments`, `technical-writing`, `tdd`, and the principles). Type one directly when you want it on its own:

```
/aa:how do we cancel runs? do we have an n+1 when we look up every run to cancel?
```

```
/aa:interrogate review this pr.
```

<details>
<summary>All skills</summary>

| Skill | Use it when |
|---|---|
| [`/aa:mode`](./skills/mode/SKILL.md) | You start any non-trivial task. |
| [`/aa:help`](./skills/help/SKILL.md) | You are new to automata, or unsure which skill, playbook, or principle fits. It answers and hands you a prompt to type. It does not start the work. |
| [`/aa:in-your-own-words`](./skills/in-your-own-words/SKILL.md) | You want the agent to play back your goal and the problem before it starts. |
| [`/aa:sharpen`](./skills/sharpen/SKILL.md) | You want a prompt made deeper, not bigger, before you send it. It hands back the rewritten prompt and does not do the task. |
| [`/aa:reframe`](./skills/reframe/SKILL.md) | You cannot name what you are building. It gives 8 to 12 expert terms ranked by how much they would change what you build, borrows terms from neighboring fields, then rewrites your description with the new words. |
| [`/aa:how`](./skills/how/SKILL.md) | You want a walkthrough of how a subsystem works. |
| [`/aa:why`](./skills/why/SKILL.md) | You want to know why something was built this way. It answers from the record (commits, PR discussions), cites what the authors wrote, marks its own inferences, and says what the record does not answer. |
| [`/aa:recall`](./skills/recall/SKILL.md) | You are starting or resuming work and want your recent context on a topic rebuilt from your own chat history and the shared record. |
| [`/aa:ketchup`](./skills/ketchup/SKILL.md) | You want what changed in this chat since your last message, in plain words and small visuals, with every item waiting on you listed. |
| [`/aa:ketchup-video`](./skills/ketchup-video/SKILL.md) | You want the `/aa:ketchup` catch-up as a short subtitled video of slides, with the calls waiting on you as text under it. |
| [`/aa:blast-radius`](./skills/blast-radius/SKILL.md) | You have a small-looking change and want to know what else it could break, with the one fact that makes it safe proven by running code. |
| [`/aa:architect`](./skills/architect/SKILL.md) | You are about to write code that crosses a function boundary and want the caller's usage, types, and module shape settled first. |
| [`/aa:arena`](./skills/arena/SKILL.md) | You want N parallel attempts at the same thing, then the best parts of each. |
| [`/aa:swarm`](./skills/swarm/SKILL.md) | You want N parallel workers across different slices or races, then one aggregated report. |
| [`/aa:interrogate`](./skills/interrogate/SKILL.md) | You have a diff and want different models to try to break it, keeping only findings a run proves. |
| [`/aa:automate-me`](./skills/automate-me/SKILL.md) | You want your own `-mode` skill, drafted from how you have actually worked. |
| [`/aa:setup`](./skills/setup/SKILL.md) | You want to pick which model each role uses. It detects your models and writes `config/models.md`. |
| [`/aa:reflect`](./skills/reflect/SKILL.md) | A long task landed and you want its lessons captured as skill edits. |
| [`/aa:correct`](./skills/correct/SKILL.md) | You keep correcting agents for the same mistakes. It mines history for mistake classes, fixes each at the highest level that works (architecture, then types, lint, and CI, then tests, with docs last), and keeps a table pairing each rule with what enforces it. |
| [`/aa:teach`](./skills/teach/SKILL.md) | You want to understand a change or subsystem, not only have it summarized. It runs how and why and builds one plain explanation, diagram by diagram. |
| [`/aa:tdd`](./skills/tdd/SKILL.md) | You are fixing a bug and there is a cheap local test path. It writes the failing test first, then the fix. |
| [`/aa:benchmark-checklist`](./skills/benchmark-checklist/SKILL.md) | You ran a benchmark or measured a speedup or regression. It vets the number before you report or act on it. |
| [`/aa:no-comments`](./skills/no-comments/SKILL.md) | You want comments stripped before review. It spawns Comment Sicko, fixes accepted findings, and offers encodings for claimed constraints. |
| [`/aa:typescript-best-practices`](./skills/typescript-best-practices/SKILL.md) | You are reading or editing TypeScript. It grounds the type-system-discipline principle in syntax. |
| [`/aa:figure-it-out`](./skills/figure-it-out/SKILL.md) | No bundled playbook fits. It designs a rigorous, auditable playbook for the task. |
| [`/aa:show-me-your-work`](./skills/show-me-your-work/SKILL.md) | You want a reviewable decision trail. It logs decisions to a TSV you can commit. |
| [`/aa:create-verification-skill`](./skills/create-verification-skill/SKILL.md) | Your project has no scripted way to prove app behavior. It generates a project-local `verify-<app>` skill with a feature map, for any language or platform. |
| [`/aa:maintain-verification-skill`](./skills/maintain-verification-skill/SKILL.md) | Your verify skill's feature map has drifted from the app. It runs source readers and one live pass, and opens at most one PR of proven corrections. |
| [`/aa:create-formal-verification-skill`](./skills/create-formal-verification-skill/SKILL.md) | Tests cannot reach the case that breaks a race, retry, state machine, parser, or unsafe code. It verifies one property with the tool that fits and generates a project-local skill to recheck it. |
| [`/aa:maintain-formal-verification-skill`](./skills/maintain-formal-verification-skill/SKILL.md) | Code your formal verification covers has changed. It updates the model, harness, or properties, reruns, and says whether each failure is drift in the verification or a bug in the code. |
| [`/aa:statechart`](./skills/statechart/SKILL.md) | Someone who owns the behavior needs to see it. It checks a TLA+ model, draws what the user sees as a Mermaid statechart, marks each state that breaks a rule, and gives the shortest path to each one. |
| [`/aa:unslop`](./skills/unslop/SKILL.md) | You are cleaning up writing. It removes AI tells. |
| [`/aa:bro`](./skills/bro/SKILL.md) | You want the last message restated in plain language, no jargon. |
| [`/aa:technical-writing`](./skills/technical-writing/SKILL.md) | You write docs, RFCs, READMEs, PR descriptions, or commit messages. It applies a layered doc standard (Diátaxis, Google developer style, STE, Global English). |

</details>

### Examples

<details>
<summary>All the examples</summary>

```
bug fix:           /aa:mode this pr has a subtle bug where the scroll drifts every 750ms even
                   when idle. repro first, then fix and verify.
perf:              /aa:mode a big list takes a second or two to load even though we virtualize.
                   run a cpu trace and tell me why.
feature:           /aa:mode build a small feature behind a feature flag. verify it really works.
prototype:         /aa:mode build two prototypes of the markdown renderer so we can compare.
                   spawn an agent for each.
multi-phase:       /aa:mode open source these skills as a plugin. nothing internal leaks, work
                   in a temp dir, show me the dependency graph first.
overnight run:     /aa:mode i'm going to bed. land the stack even if ci flakes. i want
                   everything merged by morning.
babysit:           /aa:mode check on pr 123. anything outstanding?
visual parity:     /aa:mode the row spacing is too tall when this flag is on. the second image
                   is correct. repro and fix until it matches.
figure it out:     /aa:mode i'm stepping away. migrate every caller from the synchronous store
                   to the new async one, keeping behavior identical. i want to trust it was done
                   right when i'm back.
how:               /aa:how do we cancel runs? do we have an n+1 when we look up every run to
                   cancel?
why:               /aa:why is this feature flag not on yet?
architect:         /aa:architect design this instrumentation to be high signal with no false
                   positives.
arena:             /aa:arena take my prompt to the arena verbatim. i want to compare their
                   proposals with yours.
swarm:             /aa:swarm check every package under packages/ against its check.sh. one worker
                   per package. one report.
interrogate:       /aa:interrogate review this pr.
tdd:               /aa:tdd implement
unslop:            /aa:unslop the new changes, and tighten them.
reflect:           /aa:reflect that took too long. capture what we learned so the next run doesn't
                   repeat it.
correct:           /aa:correct
show-me-your-work: /aa:show-me-your-work keep a decision trail i can review when i'm back.
automate-me:       /aa:automate-me
help:              /aa:help which skill should i use to review this branch?
```

</details>

## The `aa:agent` and Comment Sicko subagents

`/aa:mode` runs in the chat that receives it. That chat owns the playbook, the todo list, and every subagent spawn.

[`aa:agent`](./agents/agent.md) is the subagent type for delegates spawned during a run. It reads the mode's `SKILL.md` in full, including the principles index, before it does any work. A hook in [`hooks/hooks.json`](./hooks/hooks.json) hands it the path of that file. Substituting `general-purpose` skips that read. Do not spawn `aa:agent` to run the playbook itself.

Every agent a run starts reads [`skills/mode/worker.md`](./skills/mode/worker.md) first. It holds the rules that reach a worker no other way, because the skills load only from a slash command.

[Comment Sicko](./agents/comment-sicko.md) is a comment reviewer, available as `subagent_type: "aa:comment-sicko"`. Invoke it through [`/aa:no-comments`](./skills/no-comments/SKILL.md), not directly.

## Principles

Twenty-four short skills hold one principle each. `aa:mode` indexes them inline. The standalone files exist so other skills can reference a principle by name, and so the index can point at the full rule.

<details>
<summary>All twenty-four principles</summary>

| Principle | Group | Rule |
|---|---|---|
| [laziness-protocol](./skills/principle-laziness-protocol/SKILL.md) | core | Bias toward deletion and the smallest change that solves the problem. |
| [foundational-thinking](./skills/principle-foundational-thinking/SKILL.md) | core | Apply before writing logic: choosing core types and data structures, sequencing scaffold-vs-feature work, asking what concurrent actors share. Get the data structures right so downstream code becomes obvious. |
| [redesign-from-first-principles](./skills/principle-redesign-from-first-principles/SKILL.md) | core | Redesign as if the requirement had been a foundational assumption from day one, instead of bolting it on. |
| [attack-the-premise](./skills/principle-attack-the-premise/SKILL.md) | core | Apply when two or more fixes that share one premise have failed the same gate. Write the premise down and test it directly before you write another fix that assumes it. |
| [subtract-before-you-add](./skills/principle-subtract-before-you-add/SKILL.md) | core | Remove dead weight, redundant validators, and stub references first, then build on the simpler base. |
| [minimize-reader-load](./skills/principle-minimize-reader-load/SKILL.md) | core | Count layers between question and answer, and hidden state in the reader's head; collapse one-caller wrappers and shrink mutable scope. |
| [outcome-oriented-execution](./skills/principle-outcome-oriented-execution/SKILL.md) | core | Apply during planned rewrites and migrations with explicit phase boundaries. Converge on the target architecture; don't preserve smooth intermediate states with throwaway compatibility code. |
| [experience-first](./skills/principle-experience-first/SKILL.md) | core | Choose user delight over implementation convenience; ship fewer polished features over more rough ones. |
| [exhaust-the-design-space](./skills/principle-exhaust-the-design-space/SKILL.md) | core | Build 2-3 competing prototypes and compare side by side before committing. |
| [build-the-lever](./skills/principle-build-the-lever/SKILL.md) | core | Apply to any non-trivial work, not just bulk work: edits, migrations, analyses, checks. Build the tool that does it or proves it (codemod, script, generator, or a skill your subagents follow) instead of working by hand. The tool is the artifact a reviewer can rerun. |
| [model-the-domain](./skills/principle-model-the-domain/SKILL.md) | architecture | Encode the domain in a structure instead of scattered conditionals. |
| [boundary-discipline](./skills/principle-boundary-discipline/SKILL.md) | architecture | Concentrate guards at system boundaries (CLI, config, network, external APIs); trust internal types and keep business logic in pure functions. |
| [type-system-discipline](./skills/principle-type-system-discipline/SKILL.md) | architecture | Make illegal states unrepresentable, brand semantic primitives, parse external data at boundaries, exhaust variants, derive from authoritative schemas. |
| [make-operations-idempotent](./skills/principle-make-operations-idempotent/SKILL.md) | architecture | Converge to the same end state regardless of partial prior runs. |
| [migrate-callers-then-delete-legacy-apis](./skills/principle-migrate-callers-then-delete-legacy-apis/SKILL.md) | architecture | Migrate callers and delete the old API in the same wave instead of preserving compatibility layers. |
| [separate-before-serializing-shared-state](./skills/principle-separate-before-serializing-shared-state/SKILL.md) | architecture | Eliminate the sharing first; serialize structurally only when one shared writer is a real invariant. |
| [prove-it-works](./skills/principle-prove-it-works/SKILL.md) | verification | Apply after completing a task, before declaring done. Verify against the real artifact (run the feature, read the actual value, inspect the diff), not a proxy, self-report, or 'it compiles.'. |
| [fix-root-causes](./skills/principle-fix-root-causes/SKILL.md) | verification | Trace each symptom back to the first place the system went wrong and fix it there. A guard is a fix only when the state it handles is legitimate. |
| [sequence-verifiable-units](./skills/principle-sequence-verifiable-units/SKILL.md) | verification | Apply to multi-step work (sweeps, migrations, runs of similar edits) and to how you stack commits and PRs. Break work into small units that each end in a verifiable state, check each before the next, and order delivery so the sequence proves itself to a reviewer. |
| [test-behavior-not-implementation](./skills/principle-test-behavior-not-implementation/SKILL.md) | verification | Apply when you write, change, or keep a test. Assert what the code's users can observe, so the test fails when that behavior breaks and keeps passing when only the internals change. |
| [explain-the-number](./skills/principle-explain-the-number/SKILL.md) | verification | Apply before you trust, report, or act on a number you measured: a speedup, a regression, a throughput, a latency, or an eval result. Find what limits it, and rule out that it measured something other than the work you think. |
| [guard-the-context-window](./skills/principle-guard-the-context-window/SKILL.md) | delegation | Route bulk to subagents; keep summaries in the main thread, not raw payloads. |
| [never-block-on-the-human](./skills/principle-never-block-on-the-human/SKILL.md) | delegation | Proceed, present the result, let the human course-correct after the fact; reserve confirmation for irreversible actions. |
| [encode-lessons-in-structure](./skills/principle-encode-lessons-in-structure/SKILL.md) | meta | Encode the rule as a lint, metadata flag, runtime check, or script instead of more text. |

</details>

## Removed from upstream

The port removed the pstack pieces that only work in Cursor: Custom Modes, cloud agents, Automations (the "benny" pack), Bugbot, `control-ui` and `control-cli`, `/deslop`, `make-bot-ui`, Cursor's `/visualize` and Cursor's built-in `create-skill`. [`docs/removed-upstream.md`](./docs/removed-upstream.md) lists each one, what it did, and the status of its replacement.

Two have a recorded replacement:

- Custom Modes: type `/aa:mode` in the sessions that need it.
- The cross-vendor seats (upstream's Gemini seat and cross-vendor judge): external seats that GitHub Copilot CLI runs. automata has no Gemini seat.

## Why are there no planning skills?

automata has no planning skill. Claude Code's plan mode works alongside it. When you want a written plan, ask `/aa:mode` for one. That runs the [Multi-phase plan playbook](./skills/mode/playbooks/multi-phase-plan.md), which writes the plan and does not implement it.

## Make it yours

`aa:mode` is one style. You may not want exactly that.

Type [`/aa:automate-me`](./skills/automate-me/SKILL.md). It mines your recent transcripts and drafts a `<your-name>-mode` skill from how you have actually worked. You keep `aa:mode` and get your own mode skill alongside it.

Models are configurable too. Type [`/aa:setup`](./skills/setup/SKILL.md). It detects the models you have access to and writes `config/models.md`, which maps each role to a model. A rerun keeps any role you changed and drops lines for retired roles. To restore a default, delete that role's line.

## License

MIT. automata is a fork of pstack by Lauren Tan (MIT). See [`LICENSE`](./LICENSE) and [`UPSTREAM.md`](./UPSTREAM.md).
