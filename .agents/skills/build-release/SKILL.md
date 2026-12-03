---
name: build-release
description: Build the latest B3 Code fork for Apple Silicon and install or replace B3 Code.app in the current user's Applications folder on request.
---

# Build and install B3 Code

Use `origin/b3-code` as the release source. A normal invocation updates the local B3 application bundle. Publishing a release or merging upstream are separate tasks.

## Select the build

1. Check that the host is an Apple Silicon Mac, and that `origin` points to the B3 fork. Run `git fetch --no-tags origin b3-code` and record `git rev-parse FETCH_HEAD`. A failed fetch means the latest revision is unknown. Honor an explicitly requested B3 revision instead when provided.
2. Build the recorded commit from a clean checkout. Reuse the current checkout if it is clean and already at that commit. Otherwise use a detached sibling worktree and remove it after collecting the artifacts. Preserve uncommitted work.
3. Inspect the selected revision's desktop packager before building. The first branch-setup commit still produces upstream T3 Code. Installing B3 requires a packager that produces `B3 Code.app` with its own bundle identifier. If the selected revision still packages T3, explain the blocker before starting the build. Renaming an upstream .app in Finder would retain its identity. For a B3-ready revision, use the [fork release checks](../../../docs/operations/b3-fork.md#verify-and-install-a-local-release) and the checkout’s dependency setup instructions for Vite+, the locked dependencies, Xcode Command Line Tools and the macOS Rust target.

## Package and check

Use a new output directory for each build. From the selected checkout, run:

```sh
b3_output=$(mktemp -d "${TMPDIR:-/tmp}/b3-release.XXXXXXXX") || exit 1
T3CODE_DESKTOP_SIGNED=false T3CODE_DESKTOP_SKIP_BUILD=false \
  vp run dist:desktop:dmg:arm64 --output-dir "$b3_output"
```

Create the user’s Applications directory if needed. Use the ZIP produced alongside the DMG. Extract it with `/usr/bin/ditto -x -k` into a fresh staging directory under `~/Applications` so the final move stays on one filesystem. Check that the top-level application is exactly `B3 Code.app`. Read `CFBundleIdentifier` and `CFBundleExecutable` from its `Contents/Info.plist`; require the expected fork identifier from the selected source and an arm64 executable (`lipo -verify_arch arm64`). Verify the completed app with `codesign --verify --deep --strict` and confirm `codesign -dv --verbose=4` reports an ad hoc signature. A signature failure is a packaging issue; resolve it at the packager so nested helpers and entitlements are preserved.

## Replace the app

Handle only `~/Applications/B3 Code.app`. Reject a symlink or an existing app with a different bundle identifier. If B3 is running, finish staging first and arrange a normal quit. If that instance hosts this agent session, give the user the staged path and the exact remaining install commands to run from Terminal after quitting. Preserve active sessions and leave the upstream app in place.

For an upgrade, move the previous bundle to a fresh sibling backup directory, then rename the verified staged app into its final location. A first install needs only the final rename. Verify the installed signature and identifier. If placement or verification fails, move the failed new bundle aside and restore the previous bundle, if present. Report the commit, installed version, application path, and previous-bundle location if present.

Do not launch against the real shared T3 home as an installation test. T3 and B3 use the same application data, and its active server owns that state. A binary rollback is safe only if the older version can read the shared schema. Keep any rollback of user data separate from replacing the binary.
