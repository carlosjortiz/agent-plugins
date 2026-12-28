# Set up automata

In this page you load the plugin, pick which models automata uses, and run your first task. Setup is one command plus a short conversation.

## Load the plugin

automata is not installed from a marketplace. A launcher starts Claude Code with `--plugin-dir`, in every folder:

```text
claude --plugin-dir <path to automata>
```

Every command in this guide takes the `aa:` prefix, such as `/aa:setup`. Only `/aa:mode` and `/aa:recall` can load without you typing them: Claude can invoke `/aa:mode`, for example, when another session sends it a kickoff, and `/aa:recall` when it needs the context of earlier sessions. No other skill loads from your words alone: you type its command, or `/aa:mode` runs it for you.

## Pick your models

Run:

```text
/aa:setup
```

[`/aa:setup`](../../skills/setup/SKILL.md) detects the models you have access to, asks for a reasoning budget, shows you each role (code delegates, judgment, the review panels), and asks what you want. Answer the questions. It writes `config/models.md` in the plugin folder, the file every automata skill reads when it picks a model.

The defaults are the same as the `large` budget. Code, prose, and judgment run on `opus` at `xhigh` reasoning, and the panels and swarm workers run at `high`. No role runs above `xhigh`. Outside a panel, `fable` runs only when you name it for a task, when a role's line names it, or after two `opus xhigh` runs of the same brief fail their check. `medium` lowers each role one level and `small` lowers it two, and both spend fewer tokens.

A model is one of two kinds. Claude models (`opus`, `sonnet`, `haiku`, `fable`) run as `Agent` subagents. An entry `copilot:<id>`, such as `copilot:gpt-6.3-astra`, is an external seat: a model from another vendor that runs in GitHub Copilot CLI, in a herdr terminal that is a child of the session. Setup confirms each external seat before it writes it, and it needs `hc` and `copilot` on the PATH. [`external-seats.md`](../../skills/mode/references/external-seats.md) has the details.

By default the design panel (`arena runners`) is `fable`, `opus`, and `copilot:gpt-6.3-astra`. The review panel (`interrogate reviewers`) is `opus`, `copilot:gpt-6.3-astra`, and `copilot:gpt-6.2-sol`. The two judge roles, `arena cross-judge` and `skill eval judge`, each hold a pool. One judge runs: the first entry from another vendor than the session.

You only override what you care about. A role with no line in the file keeps the skill's default. To restore a default, delete that role's line. A rerun of `/aa:setup` keeps any role you changed, and drops a line whose role no longer exists.

Set a role to `inherit` and automata omits the subagent's `model` and `effort`, so the subagent runs on the session model. `inherit` is not a model name. For a panel role the value is a list, and one subagent runs per entry, so the list length sets the panel size. Setup also configures `swarm workers`, the default model for every `/aa:swarm` worker unless a race names a model for each arm.

## Accept the verification offers, or don't

At the end of setup, `/aa:setup` looks for a way to prove app behavior in your project, either a `verify-*` skill or an existing harness. If it finds neither, it offers once to generate one with [`/aa:create-verification-skill`](../../skills/create-verification-skill/SKILL.md).

Say yes and it writes `.claude/skills/verify-<app>/` in the repository, a project-local skill that teaches agents to drive your app the way a user does. It proves the skill works once before handing it over. Say no and setup moves on. You can run `/aa:create-verification-skill` yourself any time. [Verify and ship](./06-verify-and-ship.md#create-a-project-verification-skill) covers it in depth.

If you're new to automata, say yes. An agent that can check its own work keeps going until the check passes. An agent that can't hands every result back to you to check by hand. Of everything in this guide, the verification skill pays off the most.

Then setup offers once to generate a formal verification skill with [`/aa:create-formal-verification-skill`](../../skills/create-formal-verification-skill/SKILL.md), unless the project already has one. Tests check the cases someone thought to write. A formal verification skill checks one key property of your code, such as "a job never runs twice at once", in every case within a stated scope. Say yes when your code has concurrency, retries, a state machine, or a parser, where a bug is costly and tests rarely reach the case that breaks. Otherwise say no, and run it later if that changes. [Verify and ship](./06-verify-and-ship.md#prove-a-property-with-a-formal-verification-skill) covers it.

Skills read `config/models.md` each time they pick a model, so a new choice applies from the next pick on. Subagents already running keep theirs.

## Keep the cost in check

automata spends extra tokens on subagents and review panels. That's the price of the rigor. To spend fewer:

- Rerun `/aa:setup` and pick a smaller reasoning budget or cheaper models. A strong model in the main chat with cheaper, faster models in the code roles is a good split.
- Set a role to `inherit` so it runs on the session's own model.
- Shorten a panel list. Each entry runs one subagent.
- Save `/aa:mode` for work that needs rigor. A small, obvious edit doesn't.

## Run your first task

Pick something real but small, and describe it the way you'd describe it to a colleague:

```text
/aa:mode add a --json flag to this command. text output stays byte-identical. verify both.
```

Watch the todo list. Its first items are the matched playbook's steps copied in, the Feature playbook for this prompt.

From here you can type normal follow-ups. Nothing keeps `/aa:mode` on for a whole session, so start each new task with `/aa:mode`. A session pays for the mode file only when it uses it.

Next: [Route work through `/aa:mode`](./02-mode.md).
