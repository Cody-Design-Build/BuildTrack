# Contributing

Use a branch and sample data. Include the behavior you changed, the checks you ran and any migration requirements. Use a disposable database for integration tests.

Keep actual names, account identifiers, local paths, pricing, attachments and access tokens out of fixtures, screenshots, logs and commit messages. Review staged files and author metadata before publishing. Report a suspected credential exposure privately to the repository owner. Avoid posting the value in an issue.

The web app and Agent have separate dependency locks. CI builds and tests the software without deploying it. Deployment and rollback procedures belong to the installation operator.

## Engineering workflow

Use a separate Git worktree and branch for each task. From the main checkout, run `git fetch origin` and `git worktree add -b <branch> ../BuildTrack-<task> origin/main`. Work and test there. Install with `npm ci` at the root and `npm ci --prefix agent` when working on the Agent. Keep unrelated edits out of the branch. Remove the worktree once the work is merged and the tree is clean.

Use the bundled pstack skills in `.agents/skills/<name>/SKILL.md` as needed. Keep small changes small.

- Trace affected callers with `blast-radius` and verify the behavior most likely to break. Use `tdd` for bugs with a focused regression test.
- Follow `typescript-best-practices` for typed code. Use `architect` before changing shared boundaries and `interrogate` for high-risk changes involving permissions, money or migrations.
- Use `ponytail-review` to spot unnecessary complexity before handoff.

Run the closest relevant tests and `git diff --check`. For UI changes, check the affected layouts with sample data. For the Agent page, run `node scripts/native-agent.mjs` and then `node scripts/native-agent-test.mjs` in a second terminal. Report checks and any gaps. Keep production releases separate from local work.
