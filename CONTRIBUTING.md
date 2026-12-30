# Contributing

Use a branch and sample data. Include the behavior you changed, the checks you ran and any migration requirements. Use a disposable database for integration tests.

Keep actual names, account identifiers, local paths, pricing, attachments and access tokens out of fixtures, screenshots, logs and commit messages. Review staged files and author metadata before publishing. Report a suspected credential exposure privately to the repository owner. Avoid posting the value in an issue.

The web app and Agent have separate dependency locks. CI builds and tests the software without deploying it. Deployment and rollback procedures belong to the installation operator.

## Architecture review

Use the [architecture guidelines](docs/architecture.md) when a change affects module boundaries, shared data, business operations, agents or views. Keep shared capabilities available and apply the [switch criteria](docs/architecture.md#when-to-offer-a-switch) before exposing a workspace toggle. Include answers to the relevant review questions in your change description.

## Document features as you build them

Contributors and coding agents should update public docs in the same change as the feature. Start from a clean clone and assume the reader has no access to the original installation. Keep each procedure in one place and link to it.

- **Using the feature.** Update the [user guide](docs/guide.md) or relevant feature README. Explain where to find it, who can use it, what happens by default and what success looks like.
- **Installing it.** Link new optional services from the [README](README.md) and [self-hosting guide](docs/self-hosting.md). Cover dependencies, provider registration, callbacks, permissions, migrations, storage and service startup where applicable. Distinguish browser build flags from server settings. Use placeholders and show where secrets belong.
- **Running it.** Describe differences between a Linux VPS and a Mac mini when they matter. Label unsupported or untested paths. Include a safe check, likely failure symptoms and recovery or rollback steps. Update example configuration when settings change.
- **Checking it.** Try the documented steps with sample data, check links and state what still needs live verification. If behavior and setup are unchanged, explain why docs were unnecessary in the handoff.

See [Gmail setup](docs/gmail.md) for an example.

## Instructions for coding agents

[AGENTS.md](AGENTS.md) contains the shared project rules. Claude Code imports the same file through CLAUDE.md. If your tool does not load repository instructions automatically, point it to AGENTS.md.

Operators can put private deployment instructions in `~/.config/buildtrack/operator.md` on each development machine. This optional file applies to local worktrees for that user. Keep secrets in your credential store. Git only distributes the shared rules. After pulling changes, start a fresh agent session or reload its instructions.

## Engineering workflow

Use a separate Git worktree and branch for each task. From the main checkout, run `git fetch origin` and `git worktree add -b <branch> ../BuildTrack-<task> origin/main`. Work and test there. Install with `npm ci` at the root and `npm ci --prefix agent` when working on the Agent. Keep unrelated edits out of the branch. Remove the worktree once the work is merged and the tree is clean.

Use the bundled pstack skills in `.agents/skills/<name>/SKILL.md` as needed. Keep small changes small.

- Trace affected callers with `blast-radius` and verify the behavior most likely to break. Use `tdd` for bugs with a focused regression test.
- Follow `typescript-best-practices` for typed code. Use `architect` before changing shared boundaries and `interrogate` for high-risk changes involving permissions, money or migrations.
- Use `ponytail-review` to spot unnecessary complexity before handoff.

Run the closest relevant tests and `git diff --check`. For UI changes, check the affected layouts with sample data. For the Agent page, run `node scripts/native-agent.mjs` and then `node scripts/native-agent-test.mjs` in a second terminal. Report checks and any gaps. Keep production releases separate from local work.
