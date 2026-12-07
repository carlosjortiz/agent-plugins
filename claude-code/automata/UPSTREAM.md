# Upstream

automata (`aa`) is a fork of [pstack](https://github.com/cursor/plugins/tree/main/pstack) by Lauren Tan (MIT), taken from its generated Claude Code tree.

| Field | Value |
|---|---|
| Source | `cursor/plugins`, folder `harness/pstack/claude-code` |
| pstack version | 0.15.48 |
| Upstream commit | `b7b93c3` (2026-11-26) |
| Local upstream clone | `D:\third-party\cursor-plugins` (sparse: `pstack`, `harness/pstack`) |

## Pulling upstream changes

1. `git -C D:\third-party\cursor-plugins pull`
2. Diff `harness/pstack/claude-code` between the upstream commit in this table and the new `HEAD` of the upstream clone (`git -C D:\third-party\cursor-plugins diff b7b93c3 HEAD -- harness/pstack/claude-code`), not against this repo's files, so local changes are not mistaken for upstream ones.
3. Port the changes that still apply, then update this table.
