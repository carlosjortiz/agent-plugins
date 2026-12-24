### Opening a PR

Invoked at the end of every other playbook.

Work from a git worktree off the base branch the project's instructions name for this work, or off trunk when they name none, and keep unrelated work out of it. Rebase into small, landable commits.

Create the PR with the session's pull request skill, when the skill catalog lists one. It owns the title, the body and the base branch, so write none of them yourself. With no such skill, open it with `gh pr create` without `--draft`, or `origin pr create --status open` when Origin's CLI resolves the repository, and write the title and body per the **technical-writing** skill.

Stack follow-ups by base branch. Open PRs ready, never as a draft. Opening a PR does not start a babysit.
