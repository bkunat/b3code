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

## Independent data and first launch

Open B3 normally after installation. It creates its own server home at `~/.b3code`, its conversation database at `~/.b3code/userdata/statev2.sqlite`, and its Electron profile at `~/Library/Application Support/b3code-v2`. Official T3 can keep running. Each app owns its locks, projects, sessions, attachments, and worktrees. A B3 release that previously used shared storage left its history in T3’s data directory. Open official T3 to access that history.

On the first packaged macOS launch, B3 copies compatible server, client, and window preferences, keybindings, and the selected published theme’s JSON. If a T3 preference file links to a JSON or JSONC dotfile outside both apps, B3 writes a regular file with its compatible values. It keeps any preference file that already exists in B3. Later edits stay with the app where you made them. Browser profiles, renderer-local themes, theme background images, credentials, and managed worktree locations stay with T3. An existing Claude or Codex CLI account can still be used. A B3-managed Codex installation needs its own sign-in.

Add your repository folders to B3 to start new threads. Actions defined in a checkout are available when you add it. Actions saved only in T3’s project database stay with that project in T3.

Set `B3CODE_HOME` to override B3’s server home and `B3CODE_ELECTRON_USER_DATA` to override the Chromium profile. When set, `T3CODE_HOME` identifies the official preference source. A test or custom B3 destination without an explicit source skips the import. B3’s local CLI and its desktop must agree on the B3 server home. Keep the B3 and T3 paths distinct on each Mac.

## Verify and install a local release

From the fork checkout, run the [build-release installer](../../.agents/skills/build-release/SKILL.md) on an Apple Silicon Mac with Vite+, Xcode Command Line Tools, and Rust with the `aarch64-apple-darwin` target.

```sh
bash .agents/skills/build-release/install.sh
```

The installer fetches `origin/b3-code`, builds in a clean detached worktree, and verifies the arm64 ZIP against the selected commit before replacing `~/Applications/B3 Code.app`. The packager applies ad-hoc signing, which requires no Apple Developer Program membership. If B3 is running, use the resume command printed by the installer after quitting B3 normally. The installer never opens B3 or starts, stops, or replaces official T3, its service, or its CLI shim. [Prerequisites](00_development.md#macos-dmg-prerequisites)

Use a disposable B3 home and Chromium profile for packaged checks. To exercise the import, put synthetic T3 preferences in a third directory. For example:

```sh
(
  set -e
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/b3-smoke.XXXXXXXX")
  profile="$scratch/chromium"
  app="$HOME/Applications/B3 Code.app"
  mkdir -p "$scratch/official/userdata" "$scratch/b3" "$profile"
  printf '%s\n' '{"confirmThreadArchive":true}' > "$scratch/official/userdata/client-settings.json"
  env -u ELECTRON_RUN_AS_NODE T3CODE_HOME="$scratch/official" B3CODE_HOME="$scratch/b3" \
    B3CODE_ELECTRON_USER_DATA="$profile" "$app/Contents/MacOS/B3 Code" --user-data-dir="$profile"
)
```

1. Verify the imported preference in B3 and the absence of T3 projects and threads in the new database. Edit a B3 preference, change the source fixture, then relaunch B3 with the same directories. Check that each app retains its own setting, including while the other owns its database. Verify the effective database and Chromium paths in startup diagnostics.
2. Run Claude and Codex locally. Verify GitHub PR access and Git-over-SSH in a test repository. Run a project build action and interact with a local iOS Simulator through the Device panel as both a user and an agent.
3. Verify the server listens only on loopback, including with no policy file and with legacy sharing settings. Exercise disabled routes and tools and observe process traffic during startup and a local session. Account for expected provider and GitHub requests. Check that official release feeds, server self-update and recovery fallback paths cannot install upstream software over B3.

Keep release selection on reviewed `b3-code` revisions. The [upstream release runbook](03_release.md) covers upstream's publishing infrastructure. Local B3 builds use the packager's `--publish never` setting.
