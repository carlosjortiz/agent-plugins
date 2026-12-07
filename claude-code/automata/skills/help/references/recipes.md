# Prompts worth copying

Swap in the real paths, skills, and done checks. Informal wording works.

## Understand

- `/aa:mode read <thread>. restate the underlying issue in your own words, in plain english.`
- `/aa:in-your-own-words <long or messy ask>`
- `/aa:sharpen <the prompt you're about to send>`
- `/aa:mode investigate why <symptom>. give me what we know, what data you used, and your best hypotheses. don't change any code yet.`
- `use /aa:how to understand <subsystem>. then use /aa:why to find out why it broke recently.`
- `/aa:recall my work on <topic> from last week, then read <issue>.`
- `/aa:teach me why you implemented it this way and not <other way>. what did you trade off?`
- `/aa:mode take over this branch. read the decision log, find what's done, and continue. don't redo finished work.`

## Build

- Bug: `/aa:mode <symptom>. repro first, then fix and verify.`
- Bug in an app: `/aa:mode repro this with /verify-<app>. if it repros on main, fix it and show me a video as proof.`
- Bug with a cheap test: `/aa:mode repro <bug> first. if there's a cheap test path, /aa:tdd it. then fix and rerun.`
- Feature: `/aa:mode add <behavior>. <current output> stays byte-identical. verify both.`
- Refactor: `/aa:mode move <code> into one module, zero behavior change. record the current output first and prove it's unchanged after.`
- Perf: `/aa:mode <operation> takes <time> on <fixture>. trace it, fix the measured cause, show me before and after.`

## Design and plan

- `/aa:mode prototype a few options for <feature>. take screenshots or videos for me to compare.`
- `/aa:mode we need <feature>. /aa:architect it first, and answer open questions with prototypes. let me review before proceeding.`
- `/aa:mode write a tutorial for how i would use <new package> first. then /aa:teach me why it beats the current one.`
- `ask /aa:arena for a second opinion on this thread and our approach.`
- `/aa:mode turn this design into a plan. small verifiable PRs, each with its own verification steps.`
- `/aa:mode plan the migration of <library> to <target>. small verifiable PRs. the result must match the original exactly, bugs included.`

## Review and ship

- `/aa:interrogate the whole branch, but skeptically. don't change anything yet. no nitpicks unless it's a real bug or regression.` Read the Dropped list too.
- `/aa:create-formal-verification-skill prove <property> holds in <module>, even when <steps> interleave or retry.` After merges or refactors in that code: `/aa:maintain-formal-verification-skill`.
- `/aa:swarm check every package under <dir> against its check script. one worker per package. one report.`
- `/aa:mode open the pr. small ordered commits, evidence in the description.`
- `/aa:mode babysit this pr. get it green.` For status only: `/aa:mode check on pr <number>. anything outstanding?`
- `/aa:mode land the stack.`

## Away and back

- `/aa:mode im going to bed. <goal> in a fresh worktree off <base>. done means <checks>. keep a decision log. don't ask me before committing. /loop until done. if you're truly stuck after a few hours, stop and write up why.`
- `/aa:show-me-your-work catch me up on what you did last night.` Read its Attention section first.
- `/aa:ketchup` catches you up on this chat since your last message and lists every call that waits on you.
- `/aa:mode full autopilot on this queue. each item is independent.`
- `/aa:mode autopilot these changes, but don't merge. i'll land them.`
- `/aa:reflect capture what we learned so the next run doesn't repeat it.` Approve only edits that change a future decision.
- `/aa:bro` restates the last reply in plain words.
