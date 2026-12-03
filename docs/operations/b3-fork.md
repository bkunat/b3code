# Maintaining B3 Code

B3 Code is an unofficial fork for running Claude and Codex on an Apple Silicon Mac. Its purpose is to keep the desktop coding, GitHub, and local simulator workflows while removing remote access and telemetry from the shipped app.

The branch setup and local build skill are the first stage. The inherited packager still produces T3 Code. The product boundaries and compatibility checks below are the acceptance criteria for a B3 release.

## Keep two branches

`origin` is the fork at `bkunat/b3code`. `upstream` is `pingdotgg/t3code`. A fresh clone of the fork can add the second remote with `git remote add -t main --no-tags upstream https://github.com/pingdotgg/t3code.git`.

Keep `main` as a fast-forward mirror of upstream. Maintain fork changes on `b3-code`. To prepare a sync from a clean checkout:

```sh
git fetch origin
git fetch upstream
git push origin refs/remotes/upstream/main:refs/heads/main
git switch main
git merge --ff-only upstream/main
git switch -c sync/upstream-$(git rev-parse --short upstream/main) origin/b3-code
git merge upstream/main
```

If the mirror diverges, inspect the commits before changing either remote branch. Review what upstream added, including new services, tool registrations, telemetry sinks and update paths that could enter the Mac package without causing a merge conflict. Resolve conflicts on the sync branch, run the relevant checks below and `vp run check:changed`, then merge the reviewed result into `b3-code`. Preserve published branch history. Updating the mirror does not cut a B3 release.

## Decide what ships

| Area                       | Keep working                                                                                                     | Exclude from the shipped Mac app                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connections                | Authenticated loopback server used by Electron                                                                   | Remote clients and pairing, LAN and Tailscale sharing, Connect relay, guest links, linked environments, SSH environment management and preview tunnels |
| Agents and source control  | Local Claude and Codex with their existing sign-in options, Git including SSH remotes, GitHub PRs and CI         | Other provider adapters and arbitrary provider registries                                                                                              |
| Testing                    | Manual and agent control of local simulators, Xcode tests, project build actions, worktrees, manual web previews | SSH device hosts, Expo EAS and Simlock device pools, agent control of the embedded browser, importing another browser's cookies                        |
| Automation and diagnostics | Local scripts and tasks, local diagnostic logs                                                                   | Incoming task and workflow webhooks, product analytics, relay tracing and outbound telemetry exporters                                                 |

Use these boundaries in the UI, Electron IPC, server routes, CLI, and agent tools. A hidden switch alone leaves the capability reachable. Existing T3 settings and stored pairings must never turn a removed capability back on. Keep reading the installed [managed policy](../user/managed-policy.md) so existing restrictions continue to apply. The Mac package needs the web renderer. Upstream source that stays outside the shipped package can stay in Git to make merges easier. Retain the [MIT notice](../../LICENSE) and use the fork's own name and icon under the [branding policy](../../TRADEMARK.md).

## Share the existing installation's data

B3 and official T3 should open the same local projects, worktrees, threads, attachments and settings on alternating launches. Keep upstream's [server home resolution](../../apps/desktop/src/app/DesktopStatePaths.ts) and [Electron profile resolution](../../apps/desktop/src/app/DesktopUserData.ts). Packaged defaults are `~/.t3/userdata` (including `statev2.sqlite`) and `~/Library/Application Support/t3code-v2`. This choice makes a one-time import unnecessary. Preserve settings and records owned by upstream features even when B3 ignores them.

Use distinct bundle identities and install paths. Keep upstream's CLI launcher, service, URL registrations and update configuration owned by upstream. B3 should launch its matching bundled server and enforce the fork's restrictions. If T3 or a background service already owns the shared state, B3 should prompt for an orderly switch. Preserve upstream's [server ownership lock](../../apps/server/src/serverOwnership.ts) and ensure only one Electron process owns the shared Chromium profile. Never attach B3 to an unrestricted server to get around a lock.

Verify compatibility with the specific official build used on the target Mac. Both applications must also understand the persisted data written by the other. Use upstream-compatible migrations and trace any change to SQLite, settings, event formats, or the Electron profile. Before a real upgrade that changes one of those formats, quit both apps, stop the owning service, and take a consistent backup of both data directories. Keep repository and worktree files in place. A binary downgrade alone cannot undo a data migration. If rollback needs a backup, restoring it also rewinds subsequent history. [Upstream backup guidance](../user/thread-migration.md#keeping-a-recovery-copy)

## Verify and install a local release

Exercise the packaged arm64 app with disposable copies of the state and the Electron profile in an isolated environment. Never launch test servers against the maintainer's live installation. Record the B3 commit, merged upstream commit and official version used for the following checks:

1. With official T3, create a project and thread. Quit it, open B3, continue the thread and change a preference, quit, then reopen official T3. Check the edit, attachment and settings in both directions. Try opening the second app while the first owns the data. Confirm it does not start a second writer or adopt the other app's backend. Check provider credentials and macOS permission prompts under the new signing identity.
2. Run Claude and Codex locally. Verify GitHub PR access and Git-over-SSH in a test repository. Run a project build action and interact with a local iOS Simulator through the Device panel as both a user and an agent.
3. Verify the server listens only on loopback, including with no policy file and with legacy sharing settings. Exercise disabled routes and tools and observe process traffic during startup and a local session. Account for expected provider and GitHub requests. Check that official release feeds, server self-update and recovery fallback paths cannot install upstream software over B3.

Use the [build-release skill](../../.agents/skills/build-release/SKILL.md) for an on-demand local build and replacement of `~/Applications/B3 Code.app`. The local release uses ad-hoc signing and needs no Apple Developer Program membership. Keep release selection on reviewed `b3-code` revisions. The [upstream release runbook](03_release.md) describes upstream's cross-platform publishing infrastructure. B3's local build must not publish artifacts, tags or packages as a side effect.
