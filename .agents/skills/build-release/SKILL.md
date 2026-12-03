---
name: build-release
description: Build the latest B3 Code fork for Apple Silicon and install or replace B3 Code.app in the current user's Applications folder on request.
---

# Build and install B3 Code

From the fork checkout on an Apple Silicon Mac, run the [local installer](install.sh).

```sh
bash .agents/skills/build-release/install.sh
```

It requires native arm64, Git access to `bkunat/b3code`, Vite+, Xcode Command Line Tools, and Rust with `rustup target add aarch64-apple-darwin`. The installer locates standard Vite+ and Cargo binaries when a noninteractive shell lacks them on `PATH`.

The installer fetches `origin/b3-code`, puts the selected commit in a clean detached sibling worktree, and installs the pinned workspace dependencies with the frozen pnpm lockfile. Pass `--revision REV` for an explicitly requested commit in the fetched branch's history. If the fetch fails or the selected revision predates B3 packaging, stop and report the error.

The macOS packager produces an ad-hoc signed arm64 app. The installer extracts the ZIP with `ditto` under `~/Applications` and verifies the `B3 Code.app` bundle name, `dev.bkunat.b3code` identity, arm64 executable, deep strict signature and embedded commit. It verifies the installed bundle again and reports its version, commit and path. An upgrade retains the previous verified bundle and prints its location. A failed placement or final verification restores that bundle when present.

If B3 is running, the installer retains the verified stage and prints the exact `--install-staged` command. Quit B3 normally and run that command in Terminal. If the session is hosted by B3, give the user the printed command and staging path so they can finish after quitting. The installer handles only B3 and leaves official T3, its background service and CLI shim in place.

Use the [fork release checks](../../../docs/operations/b3-fork.md#verify-and-install-a-local-release) for a separate packaged-app test with a disposable server home and Chromium profile. On [first launch](../../../docs/operations/b3-fork.md#independent-data-and-first-launch), B3 copies compatible preferences into its own data directory and opens a fresh session database. Official T3 may remain running. Installing the bundle leaves the app closed.
