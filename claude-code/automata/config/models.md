# automata model configuration

One line per role: `<model> <effort>`, or a comma-separated list for a panel (one subagent per entry).
`<model>` is one of `opus`, `sonnet`, `haiku`, `fable`. `<effort>` is one of `low`, `medium`, `high`, `xhigh`; no role runs above `xhigh`.
`inherit` runs the role on the session model: omit `model` and `effort` on the `Agent` call.
Delete a line to fall back to the skill's default. `/aa:setup` rewrites this file.

# budget: large (xhigh)
feature, refactoring: opus xhigh
bug-fix: opus xhigh
perf-issue: opus xhigh
hillclimb: opus xhigh
judgment and prose: opus xhigh
trivial edits: opus high
arena runners: fable high, opus high, sonnet high
arena cross-judge: fable high
swarm workers: opus high
interrogate reviewers: fable high, opus high, sonnet high
skill eval judge: fable high
