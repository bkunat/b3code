#!/bin/bash
set -euo pipefail

app_name='B3 Code.app'
app_id='dev.bkunat.b3code'
mode=build
revision=
stage=
commit=
case "${1:-}" in
  '') [[ $# == 0 ]] || exit 2 ;;
  --revision) [[ $# == 2 ]] || exit 2; revision=$2 ;;
  --install-staged) [[ $# == 3 ]] || exit 2; mode=staged; stage=$2; commit=$3 ;;
  -h|--help)
    printf '%s\n' 'Usage: bash .agents/skills/build-release/install.sh [--revision REV]' \
      '       bash .agents/skills/build-release/install.sh --install-staged STAGING_DIRECTORY COMMIT'
    exit 0 ;;
  *) printf 'Unknown argument: %s\n' "$1" >&2; exit 2 ;;
esac

die() { printf '%s\n' "$*" >&2; exit 1; }
exists() { [[ -e "$1" || -L "$1" ]]; }

[[ $(/usr/bin/uname -s) == Darwin && $(/usr/bin/uname -m) == arm64 ]] ||
  die 'Run from a native arm64 shell on an Apple Silicon Mac.'
/usr/bin/xcode-select -p >/dev/null || die 'Install Xcode Command Line Tools with xcode-select --install.'

installer=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/install.sh
repo=
worktree=
output=
apps="$HOME/Applications"
[[ ! -L "$apps" ]] || die "Applications is a symlink: $apps"
mkdir -p -- "$apps"
apps=$(cd -- "$apps" && pwd -P)
destination="$apps/$app_name"
lock="$apps/.b3-release-install.lock"
locked=false
keep_stage=true
placing=false
installed=false
staged_identity=

# Exclusive rename also rejects destinations created after the bundle checks.
rename_exclusive() {
  /usr/bin/python3 - "$1" "$2" <<'PY'
import ctypes
import os
import sys

rename = ctypes.CDLL(None, use_errno=True).renamex_np
rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
RENAME_EXCL = 0x00000004
source, destination = sys.argv[1:]
if rename(os.fsencode(source), os.fsencode(destination), RENAME_EXCL) != 0:
    sys.exit(f"Cannot rename {source} to {destination}: {os.strerror(ctypes.get_errno())}")
PY
}

bundle_inode() { /usr/bin/stat -f '%d:%i' "$1"; }

cleanup() {
  local status=$?
  trap - EXIT
  trap '' HUP INT TERM
  if $placing && ! $installed; then
    status=1
    if [[ $(bundle_inode "$destination" 2>/dev/null) == "$staged_identity" ]]; then
      if mkdir -- "$stage/failed" && rename_exclusive "$destination" "$stage/failed/$app_name"; then
        printf 'Failed bundle retained at %s\n' "$stage/failed/$app_name" >&2
      fi
    fi
    if exists "$stage/previous/$app_name"; then
      if rename_exclusive "$stage/previous/$app_name" "$destination"; then
        printf 'Restored the previous B3 bundle at %s\n' "$destination" >&2
      else
        printf 'Restore failed. The previous verified bundle is at %s\n' "$stage/previous/$app_name" >&2
      fi
    fi
  fi
  if $locked; then rmdir -- "$lock" || status=1; fi
  if ! $keep_stage; then rm -rf -- "$stage" || status=1; fi
  if [[ -n "$output" ]]; then rm -rf -- "$output" || status=1; fi
  if [[ -n "$worktree" ]]; then
    if ! git -C "$repo" worktree remove --force "$worktree" && ! rmdir -- "$worktree"; then
      printf 'Could not remove temporary worktree at %s\n' "$worktree" >&2
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

plist_value() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist"; }

require_b3() {
  [[ -d "$1" && ! -L "$1" && $(plist_value "$1" CFBundleIdentifier) == "$app_id" ]] ||
    die "Expected a real B3 bundle with identifier $app_id at $1"
}

verify_bundle() {
  local app=$1 executable architectures signature
  require_b3 "$app"
  executable=$(plist_value "$app" CFBundleExecutable) || die "Missing executable name in $app"
  [[ -n "$executable" && "$executable" != */* && -f "$app/Contents/MacOS/$executable" ]] ||
    die "Invalid executable in $app"
  architectures=$(/usr/bin/lipo -archs "$app/Contents/MacOS/$executable") || die "Cannot read architectures in $app"
  [[ "$architectures" == arm64 ]] || die "Expected arm64 in $app, got $architectures"
  /usr/bin/codesign --verify --deep --strict "$app" || die "Signature verification failed for $app"
  signature=$(/usr/bin/codesign -dv --verbose=4 "$app" 2>&1) || die "Cannot read signature for $app"
  /usr/bin/grep -qx 'Signature=adhoc' <<< "$signature" || die "Expected an ad-hoc signature on $app"
  /usr/bin/grep -Fxq "Identifier=$app_id" <<< "$signature" || die "Unexpected signing identifier on $app"
}

asar_digest() {
  local checksum
  checksum=$(/usr/bin/shasum -a 256 < "$1/Contents/Resources/app.asar") || return 1
  printf '%s\n' "${checksum%% *}"
}

if [[ "$mode" == build ]]; then
  if exists "$destination"; then require_b3 "$destination"; fi
  repo=$(git -C "$(dirname -- "$installer")" rev-parse --show-toplevel)
  origin=$(git -C "$repo" remote get-url origin)
  case "${origin%.git}" in
    git@github.com:bkunat/b3code|ssh://git@github.com/bkunat/b3code|https://github.com/bkunat/b3code) ;;
    *) die 'Expected origin to point to github.com/bkunat/b3code.' ;;
  esac
  git -C "$repo" fetch --no-tags origin '+refs/heads/b3-code:refs/remotes/origin/b3-code'
  tip=$(git -C "$repo" rev-parse --verify 'refs/remotes/origin/b3-code^{commit}')
  commit=$tip
  if [[ -n "$revision" ]]; then
    commit=$(git -C "$repo" rev-parse --verify --end-of-options "$revision^{commit}")
    git -C "$repo" merge-base --is-ancestor "$commit" "$tip" ||
      die 'The requested revision is outside the fetched B3 branch history.'
  fi
  packager=$(git -C "$repo" show "$commit:scripts/build-desktop-artifact.ts")
  if ! /usr/bin/grep -Fq "$app_id" <<< "$packager" ||
     ! /usr/bin/grep -Fq 'B3 Code' <<< "$packager"; then
    die "Commit $commit does not contain the B3 macOS packager."
  fi

  export PATH="$PATH:$HOME/.local/share/vite-plus/bin:$HOME/.vite-plus/bin:${CARGO_HOME:-$HOME/.cargo}/bin"
  command -v vp >/dev/null || die 'Install Vite+ and put vp on PATH.'
  command -v rustup >/dev/null && command -v cargo >/dev/null || die 'Install Rust with rustup and put cargo on PATH.'

  worktree=$(mktemp -d "$(dirname -- "$repo")/.b3-release.XXXXXXXX")
  git -C "$repo" worktree add --detach "$worktree" "$commit"
  expected_short=$(git -C "$worktree" rev-parse --short=12 HEAD)
  output=$(mktemp -d "${TMPDIR:-/tmp}/b3-artifacts.XXXXXXXX")
  (
    cd -- "$worktree"
    rustup target list --installed | /usr/bin/grep -Fx 'aarch64-apple-darwin' >/dev/null ||
      die 'Install the Rust target with rustup target add aarch64-apple-darwin.'
    unset CARGO_TARGET_DIR CARGO_BUILD_TARGET_DIR T3CODE_DESKTOP_VERSION
    vp i --frozen-lockfile -- --yes --prod=false </dev/null
    T3CODE_DESKTOP_SIGNED=false T3CODE_DESKTOP_SKIP_BUILD=false T3CODE_DESKTOP_KEEP_STAGE=false \
      T3CODE_DESKTOP_MOCK_UPDATES=false T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=false \
      T3CODE_DESKTOP_UNTRUSTED_BUNDLE=false \
      vp run --no-cache dist:desktop:dmg:arm64 --output-dir "$output"
  )

  shopt -s nullglob dotglob
  zips=("$output"/*.zip)
  [[ ${#zips[@]} == 1 && -f "${zips[0]}" && ! -L "${zips[0]}" ]] || die 'Expected exactly one desktop ZIP.'
  stage=$(mktemp -d "$apps/.b3-release.XXXXXXXX")
  keep_stage=false
  /usr/bin/ditto -x -k "${zips[0]}" "$stage"
  entries=("$stage"/*)
  staged_app="$stage/$app_name"
  [[ ${#entries[@]} == 1 && "${entries[0]}" == "$staged_app" ]] || die "Expected the ZIP to contain only $app_name."
  verify_bundle "$staged_app"
  (
    cd -- "$worktree/scripts"
    vp exec node --input-type=module - "$staged_app/Contents/Resources/app.asar" "$expected_short" <<'JS'
import { extractFile } from "@electron/asar";

const [, , archive, expectedCommit] = process.argv;
const { t3codeCommitHash } = JSON.parse(extractFile(archive, "package.json").toString("utf8"));
if (t3codeCommitHash !== expectedCommit) {
  throw new Error(`Expected embedded commit ${expectedCommit}, found ${t3codeCommitHash}`);
}
JS
  )
  # Record the archive digest for installs resumed after the build worktree is removed.
  digest=$(asar_digest "$staged_app")
  printf '%s\n%s\n' "$commit" "$digest" > "$stage/verified-release"
  keep_stage=true
  git -C "$repo" worktree remove --force "$worktree"
  worktree=
  rm -rf -- "$output"
  output=
else
  [[ "${stage%/*}" == "$apps" && "${stage##*/}" == .b3-release.???????? && -d "$stage" && ! -L "$stage" ]] ||
    die 'Use the staging directory printed by this installer.'
  staged_app="$stage/$app_name"
fi

mkdir -m 700 -- "$lock" || die "Another B3 installation is in progress or left a lock at $lock"
locked=true
[[ "$commit" =~ ^[0-9a-f]{40}$ && -f "$stage/verified-release" && ! -L "$stage/verified-release" ]] ||
  die 'Missing or invalid verified release receipt.'
{
  IFS= read -r verified_commit
  IFS= read -r verified_digest
} < "$stage/verified-release"
[[ "$commit" == "$verified_commit" && "$verified_digest" =~ ^[0-9a-f]{64}$ ]] || die 'Staged release receipt does not match the requested commit.'
verify_bundle "$staged_app"
[[ $(asar_digest "$staged_app") == "$verified_digest" ]] || die 'Staged app.asar has changed since commit verification.'

previous_identity=
if exists "$destination"; then
  previous_identity=$(bundle_inode "$destination")
  verify_bundle "$destination"
fi
running=$(/usr/bin/osascript -l JavaScript -e \
  'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationsWithBundleIdentifier("dev.bkunat.b3code").count')
if [[ "$running" != 0 ]]; then
  printf 'Verified B3 is staged at %s\nQuit B3 Code normally. From Terminal, finish the install with:\n' "$staged_app" >&2
  printf '  bash %q --install-staged %q %q\n' "$installer" "$stage" "$commit" >&2
  exit 1
fi

staged_identity=$(bundle_inode "$staged_app")
placing=true
if [[ -n "$previous_identity" ]]; then
  [[ $(bundle_inode "$destination") == "$previous_identity" && ! -L "$destination" ]] ||
    die 'The existing B3 bundle changed during verification.'
  mkdir -- "$stage/previous"
  rename_exclusive "$destination" "$stage/previous/$app_name"
fi
rename_exclusive "$staged_app" "$destination"
verify_bundle "$destination"
[[ $(asar_digest "$destination") == "$verified_digest" ]] || die 'Installed app.asar differs from the verified release.'
version=$(plist_value "$destination" CFBundleShortVersionString)
installed=true
printf 'Installed B3 Code %s (%s) at %s\n' "$version" "$commit" "$destination"
if exists "$stage/previous/$app_name"; then
  printf 'Previous verified bundle: %s\n' "$stage/previous/$app_name"
else
  keep_stage=false
fi
