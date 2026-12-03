// @effect-diagnostics nodeBuiltinImport:off -- Set Electron profile paths and acquire its lock before Chromium opens storage.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

// These Chromium caches are rebuilt from the private profile. Their root still must be private.
const cacheDirectories = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GraphiteDawnCache",
  "GPUPersistentCache",
  "GrShaderCache",
  "ShaderCache",
]);
const chromiumLockLinks = new Set(["SingletonLock", "SingletonCookie", "SingletonSocket"]);

export function assertPrivateChromiumStores(directory: string, isProfileRoot = true): void {
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const location = NodePath.join(directory, entry.name);
    if (isProfileRoot && chromiumLockLinks.has(entry.name)) continue;
    if (
      entry.isSymbolicLink() ||
      (entry.isFile() && (NodeFS.statSync(location, { throwIfNoEntry: false })?.nlink ?? 0) > 1)
    ) {
      throw new Error(`B3 Code needs a private Chromium store at ${location}.`);
    }
    if (!entry.isDirectory()) continue;
    if (!cacheDirectories.has(entry.name)) assertPrivateChromiumStores(location, false);
  }
}

const systemErrorTag = (cause: unknown): PlatformError.SystemErrorTag => {
  switch ((cause as NodeJS.ErrnoException | undefined)?.code) {
    case "EEXIST":
      return "AlreadyExists";
    case "ENOENT":
      return "NotFound";
    case "EACCES":
    case "EPERM":
      return "PermissionDenied";
    default:
      return "Unknown";
  }
};

const syncFs = <A>(method: string, path: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) =>
      PlatformError.systemError({
        _tag: systemErrorTag(cause),
        module: "FileSystem",
        method,
        pathOrDescriptor: path,
        cause,
      }),
  });

/** @public */
export const make = FileSystem.makeNoop({
  exists: (path) =>
    syncFs("exists", path, () => {
      NodeFS.accessSync(path);
      return true;
    }).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    ),
  readFileString: (path) => syncFs("readFileString", path, () => NodeFS.readFileSync(path, "utf8")),
  makeDirectory: (path, options) =>
    syncFs("makeDirectory", path, () => {
      NodeFS.mkdirSync(path, { recursive: options?.recursive ?? false });
    }),
  remove: (path, options) =>
    syncFs("remove", path, () =>
      NodeFS.rmSync(path, {
        recursive: options?.recursive ?? false,
        force: options?.force ?? false,
      }),
    ),
  writeFileString: (path, data, options) =>
    syncFs("writeFileString", path, () =>
      NodeFS.writeFileSync(path, data, { flag: options?.flag ?? "w" }),
    ),
});

export const layer = Layer.succeed(FileSystem.FileSystem, make);
