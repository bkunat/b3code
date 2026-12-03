// @effect-diagnostics nodeBuiltinImport:off -- Electron must validate these filesystem paths synchronously before Chromium becomes ready.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const B3_HOME_NAME = ".b3code";

const SQLITE_STATE_FILES = new Set(
  ["statev2.sqlite", "state.sqlite", "server-owner.sqlite", "migrate-dev-db-lock.sqlite"].flatMap(
    (database) => ["", "-wal", "-shm", "-journal"].map((suffix) => database + suffix),
  ),
);

const STATE_ENTRIES = [
  ...SQLITE_STATE_FILES,
  "settings.json",
  "desktop-settings.json",
  "client-settings.json",
  "saved-environments.json",
  "linux-device-scale-factor",
  "themes",
  "logs",
  "secrets",
  "attachments",
  "browser-artifacts",
  "keybindings.json",
  "server-runtime.json",
];

function serverStatePaths(stateDir: string): string[] {
  return [stateDir, ...STATE_ENTRIES.map((name) => NodePath.join(stateDir, name))];
}

export function b3ServerStoragePaths(baseDir: string, ...stateDirs: string[]): string[] {
  return [
    baseDir,
    ...["caches", "worktrees", "workflows", "tools"].map((name) => NodePath.join(baseDir, name)),
    ...stateDirs.flatMap(serverStatePaths),
  ];
}

export function resolveHomeRelativePath(value: string, homeDirectory: string): string {
  if (value === "~") return homeDirectory;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return NodePath.resolve(homeDirectory, value.slice(2));
  }
  return NodePath.resolve(value);
}

type StorageLocation = { path: string; exists: boolean };

function inspectPath(value: string, inspected: Map<string, StorageLocation>): StorageLocation {
  const previous = inspected.get(value);
  if (previous) return previous;
  const parent = NodePath.dirname(value);
  if (value === parent) return { path: value, exists: true };

  // First launches have entire missing directory trees. Inspect each existing ancestor once.
  const ancestor = inspectPath(parent, inspected);
  const entry = ancestor.exists ? NodeFS.lstatSync(value, { throwIfNoEntry: false }) : undefined;
  let canonical = NodePath.join(ancestor.path, NodePath.basename(value));
  if (entry?.isSymbolicLink()) {
    try {
      canonical = NodeFS.realpathSync.native(value);
    } catch (cause) {
      throw new Error(`B3 Code storage path uses a dangling symlink: ${value}`, { cause });
    }
  }
  const location = { path: canonical, exists: entry !== undefined };
  inspected.set(value, location);
  return location;
}

const OFFICIAL_PROFILE_NAMES = [
  "t3code-v2",
  "t3code-dev",
  "t3code",
  "T3 Code (Alpha)",
  "T3 Code (Dev)",
  "T3 Code",
];

export function assertB3StoragePaths(
  destinations: readonly string[],
  homeDirectory: string,
  appDataDirectory = NodePath.join(homeDirectory, "Library", "Application Support"),
  officialHomeOverride?: string,
): void {
  const inspected = new Map<string, StorageLocation>();
  const canonicalPath = (value: string) => inspectPath(NodePath.resolve(value), inspected).path;
  const officialHomes = [NodePath.join(homeDirectory, ".t3")];
  if (officialHomeOverride?.trim()) {
    officialHomes.push(resolveHomeRelativePath(officialHomeOverride.trim(), homeDirectory));
  }
  const protectedPaths = [
    ...officialHomes.flatMap((home) =>
      b3ServerStoragePaths(home, NodePath.join(home, "userdata"), NodePath.join(home, "dev")),
    ),
    ...OFFICIAL_PROFILE_NAMES.map((name) => NodePath.join(appDataDirectory, name)),
  ];
  // macOS commonly uses a case-insensitive, Unicode-normalizing volume.
  const comparable = (value: string) => value.normalize("NFC").toLowerCase();
  const official = protectedPaths.flatMap((value) => {
    const lexical = comparable(value);
    try {
      return [lexical, comparable(canonicalPath(value))];
    } catch {
      // Keep the literal protection when an unrelated official path cannot be inspected.
      return [lexical];
    }
  });
  for (const destination of destinations) {
    const absolute = NodePath.resolve(destination);
    const location = inspectPath(absolute, inspected);
    const resolved = location.path;
    if (
      [comparable(absolute), comparable(resolved)].some((candidate) =>
        official.some((root) => candidate === root || candidate.startsWith(root + NodePath.sep)),
      )
    ) {
      throw new Error(`B3 Code storage path overlaps official T3 Code storage: ${destination}`);
    }
    if (location.exists && SQLITE_STATE_FILES.has(NodePath.basename(absolute).toLowerCase())) {
      const links = NodeFS.statSync(resolved, { throwIfNoEntry: false })?.nlink ?? 0;
      if (links > 1) {
        throw new Error(`B3 Code SQLite file has multiple hard links: ${destination}`);
      }
    }
  }
}
