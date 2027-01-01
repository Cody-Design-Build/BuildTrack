# Maintaining the Pi foundation

Read the [product plan](architecture.md#product-plan) for how the assistant serves a team. Members use Agent in the web app. Operators provide a persistent computer, model access and authorized connections. See [team service setup](../agent/README.md) and [self-hosting](self-hosting.md). A static web deployment alone cannot run the worker. The Linux service uses Linux isolation tools. Native macOS worker isolation on a Mac mini remains unverified.

## Ownership

BuildTrack consumes published [Pi](https://github.com/earendil-works/pi) packages through [the Agent manifest](../agent/package.json) and its npm lockfile. There is no Pi fork to merge. Keep upstream changes out of node_modules and propose engine fixes upstream.

- [runtime.ts](../agent/runtime.ts) adapts Chord context, Pi AI models, PiDurable’s harness, SQLite storage, conversation events and tool registration. Translate upstream event and live-state formats here before exposing them to the app.
- [codex.ts](../agent/codex.ts) handles employee device login through Pi Coding Agent. Keep credentials in the employee profile.
- Keep business rules, permissions, approvals and project state in BuildTrack. Tools use the same authorized operations as people. A resumed conversation does not grant fresh authority.

## Reviewing a release

[Dependabot](../.github/dependabot.yml) checks the Agent’s Earendil packages weekly and groups version updates into a PR. It starts on the default branch. Repository administrators can inspect update jobs under Insights → Dependency graph → Dependabot. If a release is missing, check the job log and npm publication status. Security alerts can arrive separately.

1. Read [release notes](https://github.com/earendil-works/pi/releases) and the [Durable changelog](https://github.com/earendil-works/pi/blob/main/packages/durable/CHANGELOG.md). The API is experimental. Review authentication, tool output, cancellation, storage and event changes. The 1.12.0 upgrade includes a fix for failed long-conversation summaries.
2. Review exact pins and lockfile integrity. To reproduce the initial upgrade from the repository root with Node 26.14 or newer, run the following in Bash. Substitute the reviewed release for future upgrades.

```bash
npm install --prefix agent --save-exact @earendil-works/{chord,pi-ai,pi-coding-agent,pi-durable}@1.12.0
npm ci --prefix agent
npm run check --prefix agent
git fetch origin
node scripts/pi-upgrade.mjs origin/main
```

3. Install the [Linux test prerequisites](../agent/README.md). The [upgrade check](../scripts/pi-upgrade.mjs) requires Git, tar and npm registry access. It verifies matching exact pins. When the version changes it installs the base commit’s locked Agent in a temporary directory, interrupts one synthetic offline conversation, stops another and opens both with the candidate. Expect a single completed reply and a stopped neighbor. No model login or company database is required. CI uses the merge candidate’s first parent. For a historical replay use the pre-upgrade Git revision instead of origin/main.
4. If recovery fails, preserve the previous release, inspect storage and event changes and fix the adapter or plan an explicit migration. Never reset live history to pass a test. Verify sign-in, tool permissions and review prompts with disposable accounts before rollout. Require passing checks and human release approval through the [merge queue](../CONTRIBUTING.md#merging-into-main). Do not auto-merge.

## Recovery

Before rollout, stop writes and take a protected, consistent backup of worker storage including SQLite sidecars and configuration. Verify restoration in isolation. After rollout check an existing conversation, a new turn and a stopped session. If verification fails, stop workers, preserve the failed state and reconcile any new writes or external actions before restoring the matching application and data snapshot. Never assume older code can read a newer database or replay a send safely.
