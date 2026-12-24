---
name: arena
description: "Spawn N parallel candidates at the same task, pick a base, graft the strongest parts of the losers into it. Use for /arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape."
disable-model-invocation: true
---

# Arena

Open a `TodoWrite` list with one entry per phase (Frame, Fan out, Cross-judge, Pick, Graft, Verify) before launching anything. Without `TodoWrite`, keep the list in your reply and update it at each phase.

## Phase A: Frame

Every candidate gets the same prompt, so the prompt is the contract.

1. State the artifact each candidate is producing.
2. Derive the rubric, 3-6 concrete gradeable criteria for what success looks like on *this* task. It is the picker's tool in Phase D. Candidates only see the task.
3. Pick the runners from the `arena runners` line in [`<aa>/config/models.md`](../../config/models.md), by default `fable high`, `opus high`, and `copilot:gpt-6.3-astra high`. Pass each `<model> <effort>` entry as `model` and `effort` on its `Agent` call. A `copilot:` entry is an external seat from another vendor: launch it per [`<aa>/skills/mode/references/external-seats.md`](../mode/references/external-seats.md), in a herdr terminal, not with `Agent`. An `inherit` entry is the session model, so omit `model` and `effort` and spawn `subagent_type: "general-purpose"`. If the `Agent` tool rejects a value, use the nearest valid effort of the same model or drop the seat, keep at least two runners, and say so. A runner's family is its model, so Fable is its own family. Spawn more for multiple design directions, and repeat one model when the work is generation-bound, not judgment-sensitive. Pick each subagent's reasoning level per the Subagents section of the **aa:mode** skill.
4. Give each candidate its own output location (a git worktree where possible, otherwise `/tmp/arena-<slug>/candidate-<n>/`), per the **separate-before-serializing-shared-state** principle skill.

## Phase B: Fan out

Spawn all N subagents in one message, each with the task, the path to the shared grounding, its own output path, and instructions to produce the artifact and a short rationale naming the alternatives it considered and what it rejected.

If a candidate produces no output, proceed with N-1 and note the dropout.

## Phase C: Cross-judge

After all Phase B candidates complete, spawn one judge from the `arena cross-judge` line in [`<aa>/config/models.md`](../../config/models.md), by default the pool `copilot:gpt-6.3-astra high`, `fable high`. The line is a pool: one judge runs, the first entry from another vendor than the session, per [`<aa>/skills/mode/references/external-seats.md`](../mode/references/external-seats.md). An internal judge is `subagent_type: "Explore"`, and an external one launches per that reference. Its brief says not to edit files, and you check `git status` afterward. An `inherit` entry is the session model. If the `Agent` tool rejects the value, use the nearest valid effort of the same model, or skip the judge, and say so. While you read in Phase D, the judge scores each candidate, by path label, on each rubric criterion and recommends a base.

## Phase D: Pick a base

Read every candidate end to end before picking. Score each against the rubric criterion by criterion, not on holistic feel, and compare with the cross-judge when Phase C ran one. Agreement on the base confirms the pick. Disagreement means one of you is biased or the rubric was ambiguous. Read both rationales before deciding.

Pick the base a future maintainer can extend most easily without breaking invariants. When two feel tied, prefer the cleaner boundary or smaller API, per the Laziness Protocol.

## Phase E: Graft

Walk each losing candidate once more for what is worth porting into the base, usually one or two things per candidate, not most of it. Fold each graft in by hand, per the **redesign-from-first-principles** principle skill, so the result stays coherent under one mental model. Don't paste mechanically.

If the candidates converge on one shape, that is strong agreement. Note it and ship the consensus shape. No graft is needed. If they wildly diverge, Phase A was under-specified. Reframe and re-run rather than averaging the divergence.

## Phase F: Verify

Verify the synthesized artifact like any other output, per the **prove-it-works** principle skill. If verification finds a problem the arena missed, either Phase A was wrong (re-frame and re-run) or a candidate caught it and you missed the graft (go back to Phase E). Don't paper over it.

## Outputs

One synthesized artifact, with a short synthesis note alongside naming the base and why, the cross-judge's verdict or that Phase C skipped the judge, each graft with its source candidate, what was rejected and why, any convergence or dropouts, and the verification result.
