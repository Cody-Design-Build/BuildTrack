# Working on BuildTrack

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making changes. Follow its branch, worktree and testing guidance. Preserve unrelated work.

## Architecture

Before changing shared data, module boundaries, business operations, agent capabilities or view infrastructure, read and apply the [architecture guidelines](docs/architecture.md). Address the relevant review questions in your handoff. Keep shared capabilities available and apply the [switch criteria](docs/architecture.md#when-to-offer-a-switch) before exposing a workspace toggle. Treat future capabilities as design direction and keep changes scoped to the task.

## Document features as you build them

For each feature or behavior change, update the public documentation in the same change without waiting for a reminder. Follow [the documentation checklist](CONTRIBUTING.md#document-features-as-you-build-them) and the [feature-docs skill](.agents/skills/feature-docs/SKILL.md).

Write for someone starting from a clean clone. Explain where to find the feature, who can use it and what requires setup. For optional services, include registration, permissions, configuration examples, a safe verification step and troubleshooting. Identify platform differences and untested paths, including Linux VPS and Mac mini setups where relevant. Link new guides from the README. Use placeholders for all installation-specific values.

Before handoff, report which docs changed, what you verified and any remaining gaps. If no documentation changed, explain why.

## Installation-specific instructions

At the start of a task, read `~/.config/buildtrack/operator.md` if present. It contains local operating instructions, including which Git actions may deploy an installation. Keep those details and all credentials outside the repository. Ask the operator before a production change unless they already authorized it.
