# Maintaining B3 Code

B3 Code is an unofficial fork for running Claude and Codex on an Apple Silicon Mac. Its purpose is to keep the desktop coding, GitHub, and local simulator workflows while removing remote access and telemetry from the shipped app.

The product boundaries and compatibility checks below are the acceptance criteria for a B3 release.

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

B3 and official T3 use the same local projects, worktrees, threads, attachments and settings by default. Keep upstream's [server home resolution](../../apps/desktop/src/app/DesktopStatePaths.ts) and [Electron profile resolution](../../apps/desktop/src/app/DesktopUserData.ts). Packaged defaults are `~/.t3/userdata` (including `statev2.sqlite`) and `~/Library/Application Support/t3code-v2`. Preserve settings and records owned by upstream features even when B3 ignores them.

Use distinct bundle identities and install paths. Keep upstream's CLI launcher, service, URL registrations and update configuration owned by upstream. B3 should launch its matching bundled server and enforce the fork's restrictions. If T3 or a background service already owns the shared state, B3 should prompt for an orderly switch. Preserve upstream's [server ownership lock](../../apps/server/src/serverOwnership.ts) and ensure only one Electron process owns the shared Chromium profile. Never attach B3 to an unrestricted server to get around a lock.

Verify compatibility with the specific official build before alternating between applications. Official T3 Code `0.1.13` (`bc0f04da94f6`) predates this branch. Its migration manifest ends at `119`. B3 adds migrations `120`–`126`, so the first B3 launch against shared data can advance the database beyond that official build's schema. Treat the first production switch from `0.1.13` as a data upgrade, and keep the pre-switch snapshot for rollback. Confirm bidirectional compatibility before using later official builds on the same state. [Migration manifest](../../apps/server/src/persistence/Migrations.ts)

### First production switch

1. Install the B3 bundle and complete the isolated test below. Finish active work, quit both desktop apps normally, and stop any background or standalone server that owns the shared T3 home. Check `t3 service status` if you use the upstream background service. Leave both data directories quiescent until the backup finishes. [Background service](../user/background-service.md)
2. Copy the complete server data directory and the complete Chromium profile to a fresh private directory while both are closed. This captures SQLite sidecar files along with `statev2.sqlite`, settings, secrets, attachments, and Chromium storage. For the default data paths, run the following in Terminal and keep the resulting path. Adjust source paths if you use a custom home or profile.

   ```sh
   (
     set -e
     backup=$(mktemp -d "$HOME/.b3-before-switch.XXXXXXXX")
     /usr/bin/ditto "$HOME/.t3/userdata" "$backup/userdata"
     /usr/bin/ditto "$HOME/Library/Application Support/t3code-v2" "$backup/t3code-v2"
     printf 'Pre-switch backup: %s\n' "$backup"
   )
   ```

3. Open B3 normally and allow its bundled server to finish migrations. Confirm you can open your projects and threads. Keep repository and worktree files in place.
4. For a normal switch back to official T3, let active turns and scheduled runs finish, quit B3, wait for its server to release the data, and open official T3 directly. Both apps use the same directories. An isolated round trip with official `0.1.13` confirmed that its renderer could read a new Codex reply appended by B3. Repeat that check when either version changes. Official `0.1.13` can show a B3-dispatched scheduled task as pending if B3 closed before recording its final outcome. B3 reconciles the latest pending attempt when reopened.
5. If an older build cannot open the data, quit both apps and stop the owning server before restoring a backup. Move the current server data and Chromium profile aside first. Restore both from the same snapshot and retain the moved-aside directories for later history. [Upstream backup guidance](../user/thread-migration.md#keeping-a-recovery-copy)

## Verify and install a local release

From the fork checkout, run the [build-release installer](../../.agents/skills/build-release/SKILL.md) on an Apple Silicon Mac with Vite+, Xcode Command Line Tools, and Rust with the `aarch64-apple-darwin` target.

```sh
bash .agents/skills/build-release/install.sh
```

The installer fetches `origin/b3-code`, builds in a clean detached worktree, and verifies the arm64 ZIP against the selected commit before replacing `~/Applications/B3 Code.app`. The packager applies ad-hoc signing, which requires no Apple Developer Program membership. If B3 is running, use the resume command printed by the installer after quitting B3 normally. The installer never opens B3 or starts, stops, or replaces official T3, its service, or its CLI shim. [Prerequisites](00_development.md#macos-dmg-prerequisites)

Exercise the packaged app with disposable state. The example starts empty. For migration verification, populate `t3/userdata` and `chromium` from a quiescent backup before executing the app. Pass the same disposable Chromium path in the environment and Chromium command-line argument so the profile is selected from startup. The executable name comes from the installed bundle's Info.plist.

```sh
(
  set -e
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/b3-smoke.XXXXXXXX")
  profile="$scratch/chromium"
  app="$HOME/Applications/B3 Code.app"
  mkdir -p "$scratch/t3/userdata" "$profile"
  executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
  T3CODE_HOME="$scratch/t3" B3CODE_ELECTRON_USER_DATA="$profile" \
    "$app/Contents/MacOS/$executable" --user-data-dir="$profile"
)
```

Run official T3 comparisons under a disposable macOS account or VM. Official `0.1.13` selects its own profile and doesn't implement B3's profile override. Record the B3 commit, merged upstream commit and official version for each test you run.

1. With official T3, create a project and thread with an attachment. Quit it, open B3, continue the thread and change a preference, quit, then reopen official T3. Check the edit, attachment and settings in both directions. Try opening the second app while the first owns the data. Confirm it does not start a second writer or adopt the other app's backend. Check provider credentials and macOS permission prompts under the new signing identity.
2. Run Claude and Codex locally. Verify GitHub PR access and Git-over-SSH in a test repository. Run a project build action and interact with a local iOS Simulator through the Device panel as both a user and an agent.
3. Verify the server listens only on loopback, including with no policy file and with legacy sharing settings. Exercise disabled routes and tools and observe process traffic during startup and a local session. Account for expected provider and GitHub requests. Check that official release feeds, server self-update and recovery fallback paths cannot install upstream software over B3.

Keep release selection on reviewed `b3-code` revisions. The [upstream release runbook](03_release.md) covers upstream's publishing infrastructure. Local B3 builds use the packager's `--publish never` setting.
