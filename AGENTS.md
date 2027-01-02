# Working on BuildTrack

**All changes to `main` go through a pull request and the GitHub merge queue.** Never push directly to `main`, force-update it or bypass the queue with admin privileges. This applies to documentation, fixes and agent-generated changes too.

## Start every task

1. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the installation instructions below. In an existing checkout, run `git status --short --branch`, `git worktree list` and `git fetch origin`. If the checkout is behind, read the current instructions with `git show origin/main:AGENTS.md` and `git show origin/main:CONTRIBUTING.md`. Preserve unrelated work.
2. Check open PRs and active worktrees for overlapping changes and dependencies. For edits, create a [dedicated branch and worktree](CONTRIBUTING.md#engineering-workflow) from `origin/main` or resume the one already assigned to this task. Keep the main checkout clean. Confirm the repository, account and branch before publishing.
3. Read the relevant [bundled pstack skills](CONTRIBUTING.md#local-checks) before the step they govern. Trace callers and affected workflows before editing. Choose a focused test that demonstrates the intended behavior.
4. Before any UI change, read the [design guide](docs/design-guide.md), inspect the relevant [shared UI kit](src/components/ui/) component and compare an existing use. Use kit variants and let Appearance control button corners. Verify Square and rounded settings for button changes. In the handoff, name the component used and the layouts checked.

## Required for every change

Read [the permission and portability rules](CONTRIBUTING.md#permissions-and-portable-installations) before designing a change. Apply them during implementation, testing and PR review. Register new resources and actions, enforce access at the data boundary and keep every optional provider unconfigured on a fresh clone. Report both checks in the PR, including when neither area changes.

## Temporary development processes

- Before starting a test or preview session, run `node agent/temporary.ts` in the task worktree. Check any reported abandoned gateway. Never kill by process name, port or saved PID.
- Own the processes you launch. Use the temporary server launcher pattern in `agent/team.test.ts` for new test servers. Stop previews and subprocesses on success, failure and cancellation.
- Before removing your clean task worktree, finish its tests and run `node agent/temporary.ts --stop` there. If cleanup fails, keep the worktree and investigate. Leave other worktrees and persistent services alone.

## Coordinate parallel work

Use subagents when independent investigations, implementation tasks or reviews benefit from parallel work and the current session permits delegation. Give each a bounded task, file ownership and verification criteria. Keep overlapping edits with one owner. Use isolated worktrees for independent writers. Pass these instructions to agents that do not inherit them.

The lead agent integrates the results, reviews the combined diff, reruns relevant checks and owns the PR and release handoff. Subagents report changes, tests and unresolved risks. They must not independently merge, deploy or retry a release unless explicitly assigned that responsibility.

## Before publishing and handing off

- Run the [local checks](CONTRIBUTING.md#local-checks), review the complete diff against the base and inspect staged files for unrelated changes, credentials and private data. Use sample data and document changes in the same PR.
- Push only the task branch. Open a focused PR, identify prerequisites and follow [the merge queue procedure](CONTRIBUTING.md#merging-into-main). Queue only when authorized to release. Wait for prerequisite PRs to merge first.
- Distinguish local verification, PR checks, queue checks, merge and deployment. Report the PR link, checks, documentation and remaining gaps. For an authorized deployment, verify the intended commit and service health before claiming it is live.
- After merge, verify the worktree is clean and remove only your task worktree. Leave other sessions’ branches and files alone.

## Architecture

Before changing shared data, module boundaries, business operations, agent capabilities or view infrastructure, read and apply the [architecture guidelines](docs/architecture.md). Address the relevant review questions in your handoff. Keep shared capabilities available and apply the [switch criteria](docs/architecture.md#when-to-offer-a-switch) before exposing a workspace toggle. Treat future capabilities as design direction and keep changes scoped to the task.

## Document features as you build them

For each feature or behavior change, update the public documentation in the same change without waiting for a reminder. Follow [the documentation checklist](CONTRIBUTING.md#document-features-as-you-build-them) and the [feature-docs skill](.agents/skills/feature-docs/SKILL.md).

Write for someone starting from a clean clone. Explain where to find the feature, who can use it and what requires setup. For optional services, include registration, permissions, configuration examples, a safe verification step and troubleshooting. Identify platform differences and untested paths, including Linux VPS and Mac mini setups where relevant. Link new guides from the README. Use placeholders for all installation-specific values.

Before handoff, report which docs changed, what you verified and any remaining gaps. If no documentation changed, explain why.

## Installation-specific instructions

At the start of a task, read `~/.config/buildtrack/operator.md` if present. It contains local operating instructions, including which Git actions may deploy an installation. Keep those details and all credentials outside the repository. Ask the operator before a production change unless they already authorized it.
