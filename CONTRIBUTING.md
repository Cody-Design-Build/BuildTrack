# Contributing

Use a branch and sample data. Include the behavior you changed, the checks you ran and any migration requirements. Use a disposable database for integration tests.

Keep actual names, account identifiers, local paths, pricing, attachments and access tokens out of fixtures, screenshots, logs and commit messages. Review staged files and author metadata before publishing. Report a suspected credential exposure privately to the repository owner. Avoid posting the value in an issue.

The web app and Agent have separate dependency locks. CI builds and tests the software without deploying it. Deployment and rollback procedures belong to the installation operator.

## Permissions and portable installations

Apply both checks to every PR, including work by coding agents.

For every new core or plugin list, classify its Agent write policy in [agent-policy.json](supabase/tests/agent-policy.json). Run `node scripts/agent-test.mjs scripts/base.test.ts` to compare it with the live list registry. The database suite compares that classification with registered resources. Start protected. Add a narrow action, field allowlist, reviewed tool and denial tests before enabling writes. Never use generic create or update grants without checking raw record policies. See [built-in writes](docs/business-roles.md#creating-and-editing-built-in-records).

Run `npm run test:db` for the [permission rollout rehearsal](docs/business-roles.md#review-before-activation). Extend it when changing activation or recovery. Keep the first JSON example in the connector README usable without providers. CI tests that example and runs connector tests on migration changes.

1. **Access.** Follow [business roles](docs/business-roles.md). Register each new resource and operation in a migration. Require the caller's company and action at the trusted data boundary for new protected paths. Cover direct database access, Agent, views, exports and workers as applicable. Preserve stricter domain rules. Test an allowed role, a denied member, another company and revocation. For existing paths awaiting enforcement, describe the gap. Never infer access from navigation or a job title.
2. **Clean installation.** Keep the base product usable without optional providers. Ship no working credentials, customer identifiers, private endpoints, company-specific grants, scheduled imports or preselected external accounts. Use placeholders and separate synthetic fixtures. Document registration, permissions, host configuration, explicit activation, safe verification, shutdown and revocation. Test absent configuration and configured-but-ungranted access. Check both UI and background work. A hidden button alone cannot disable a provider.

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

[AGENTS.md](AGENTS.md) contains the shared project rules. Claude Code and Gemini CLI import it through `CLAUDE.md` and `GEMINI.md`. The GitHub Copilot instructions point to the same source. If your tool does not load repository instructions automatically, point it to AGENTS.md.

Operators can put private deployment instructions in `~/.config/buildtrack/operator.md` on each development machine. This optional file applies to local worktrees for that user. Keep secrets in your credential store. Git only distributes the shared rules. After pulling changes, start a fresh agent session or reload its instructions.

## Engineering workflow

Use a separate Git worktree and branch for each task. From the main checkout, run `git fetch origin` and `git worktree add -b <branch> ../BuildTrack-<task> origin/main`. Work and test there. Install with `npm ci` at the root and `npm ci --prefix agent` when working on the Agent. Keep unrelated edits out of the branch. Remove the worktree once the work is merged and the tree is clean.

### Temporary Agent servers

With Node 26.14 or newer, run `node agent/temporary.ts` from the worktree root to count registered servers. Agent tests and `node scripts/native-agent.mjs` check the same worktree at startup, discard stale registrations and warn about missing launchers. Each temporary server checks its parent and its registration every half second. Losing either requests graceful shutdown, with a five-second fallback. Direct launches such as `npm run team --prefix agent` remain independent.

After tests finish, stop the preview with Ctrl+C. From the main checkout, substitute your clean, merged task directory below. The first command requests shutdown of **all temporary Agent servers in that worktree** and waits up to ten seconds. If you set `AGENT_CHECKOUT`, use the checkout containing that Agent instead.

```sh
node ../BuildTrack-example/agent/temporary.ts --stop &&
  git worktree remove ../BuildTrack-example
```

On timeout, keep the worktree and inspect its launcher. Raw Git removal skips the preflight. Removing the ignored `agent/.gateways.local` registrations also triggers shutdown. Servers started before this change have no registrations. Run `cd agent && node --test temporary.test.ts` to verify locally after installing Agent dependencies. Tested on Linux. macOS is unverified. No VPS setup is needed.

### Merging into main

Push your task branch and open a pull request against `main`. Other branches can build and test in parallel. Once the **build** and **connectors** checks pass and the change is approved for release, add the PR to the merge queue in GitHub or run `gh pr merge <number>` without a merge strategy. Keep dependent changes in order by waiting for the prerequisite to land before queuing its dependent PR.

The Check workflow runs independent suites in parallel. The required `build` job checks that every selected suite passed and that only intentionally omitted suites were skipped. Open the failed suite in Actions for details. The `connectors` check stays required.

- Pull requests select suites using the full diff against the merge commit’s first parent. Documentation-only edits under `docs/` or to README.md or CONTRIBUTING.md run the plan tests. Connector changes run the Python suite. App changes run the web, agent and document suites. Changes confined to the CLI, standalone agent, Supabase, Agent server, chat components listed in `scripts/ci-plan.mjs` or server tools outside the Documents plugin defer the document suite to the queue. Mixed changes combine suites. Unknown paths and missing diffs trigger full checks.
- Merge queue and manual runs always test everything. CI builds the web app in the app job. The agent tests build the API functions and CLI once per runner. Local `npm run check` still builds all three.
- A push to main reuses a successful merge queue run only for the same repository, Check workflow, main queue and exact commit. The plan logs the matching run ID. Missing matches or lookup errors run every suite again. The push workflow must still succeed before release. The production build and health checks are unchanged.

The two document jobs split the pinned examples and app pages by alternating entries. Both check the full manifest and run every capture mode on their share. The first also tests template isolation, browser printing and packages. The second checks Print / PDF. Both must pass. Download `document-diffs-1` or `document-diffs-2` for mismatches. Run `npm run test:documents` locally for all checks, or set `DOCUMENT_SHARD=1` or `2` to narrow the visual comparisons.

Run `node --test scripts/ci-plan.test.mjs` to check the selection and release rules. Use **Actions → Check → Run workflow** for a full manual check.

GitHub tests up to three queued PRs concurrently. Each candidate includes earlier entries in line. GitHub merges one PR at a time and rebuilds affected candidates if an earlier entry drops out. The merge commit keeps the prior main tip as its first parent. Direct pushes, force pushes and branch deletion are blocked. If a check fails, inspect the failing run, fix the branch and requeue. If a check never starts, confirm that the Check workflow still handles the `merge_group` event and both job names match the required checks. The separate push run on main is the release check for installations that deploy from GitHub.

Repository administrators can reproduce this in **Settings → Rules → Rulesets** on an organization repository with merge queues available. After installing the workflow, target only `main` with an active branch ruleset and no bypass actors. Require pull requests with merge commits, zero mandatory reviews and the GitHub Actions checks `build` and `connectors`. Block deletions and force pushes. Require a merge queue with build concurrency 3, minimum and maximum group size 1, merge commits, all checks passing and a 60-minute check timeout. Keep the separate up-to-date requirement off because the queue tests the combined commit. Verify the effective rules with `gh api repos/{owner}/{repo}/rules/branches/main`. On the next PR, verify that a merge-group run succeeds before the main push run starts.

If the queue removes a PR, inspect the merge-group check and compare the branch with the latest main. Resolve conflicts on the task branch and rerun affected checks before requeuing. A newer successful release can already contain an earlier change. Check ancestry with `git merge-base --is-ancestor <merge-commit> <live-commit>` before retrying an older deployment. If release automation reports a history mismatch, stop and investigate with the operator. Preserve the release checks and history.

### Local checks

Open the applicable pstack instructions in [the bundled skills](.agents/skills) at `.agents/skills/<name>/SKILL.md`. If a referenced helper is unavailable, perform the underlying review directly and disclose any limits. Keep small changes small.

- Trace affected callers with `blast-radius` and verify the behavior most likely to break. Use `tdd` for bugs with a focused regression test.
- Read `principle-type-system-discipline` and `typescript-best-practices` for TypeScript. Use `architect` before changing shared boundaries and `interrogate` for high-risk changes involving permissions, money or migrations.
- Apply `feature-docs` to behavior, setup and workflow changes.
- Use `ponytail-review` to spot unnecessary complexity before handoff.

Run the closest relevant tests and `git diff --check`. For UI changes, first read the [design guide](docs/design-guide.md), then check the affected layouts with sample data. For the Agent page, run `node scripts/native-agent.mjs` and then `node scripts/native-agent-test.mjs` in a second terminal. Report checks and any gaps. Keep production releases separate from local work.
