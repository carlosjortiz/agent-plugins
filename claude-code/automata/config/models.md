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
