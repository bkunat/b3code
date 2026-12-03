import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

it.effect("uses a separate B3 profile even when the official profiles exist", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "b3-profile-" });
    for (const profile of ["t3code-v2", "T3 Code (Dev)"]) {
      yield* fs.makeDirectory(path.join(directory, profile), { recursive: true });
      yield* fs.writeFileString(path.join(directory, profile, "Local State"), "official");
    }
    for (const isDevelopment of [false, true]) {
      const resolved = yield* resolveUserDataPath({
        appDataDirectory: directory,
        homeDirectory: directory,
        isDevelopment,
      });
      assert.equal(resolved, path.join(directory, isDevelopment ? "b3code-dev" : "b3code-v2"));
      assert.isFalse(yield* fs.exists(resolved));
    }
    const profileAlias = path.join(directory, "alias");
    yield* fs.symlink(path.join(directory, "t3code-v2"), profileAlias);
    const error = yield* resolveUserDataPath({
      appDataDirectory: directory,
      homeDirectory: directory,
      isDevelopment: false,
      userDataDirectoryOverride: profileAlias,
    }).pipe(Effect.flip);
    assert.equal(error.category, "unsafe-profile-path");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect("refuses a Chromium cookie database hard-linked to the official profile", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "b3-profile-cookies-" });
    const source = path.join(directory, "t3code-v2");
    const destination = path.join(directory, "b3code-v2");
    yield* fs.makeDirectory(source);
    yield* fs.makeDirectory(destination);
    yield* fs.writeFileString(path.join(source, "Cookies"), "fixture");
    yield* fs.link(path.join(source, "Cookies"), path.join(destination, "Cookies"));
    const error = yield* resolveUserDataPath({
      homeDirectory: directory,
      appDataDirectory: directory,
      isDevelopment: false,
    }).pipe(Effect.flip);
    assert.equal(error.category, "unsafe-profile-path");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "Local Storage",
  "Partitions",
  "Local Storage/leveldb",
  "Partitions/personal/IndexedDB",
  "Service Worker/Database",
])("rejects a Chromium store linked out of the B3 profile at %s", (store) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "b3-linked-profile-" });
    const official = path.join(directory, "t3code-v2", store);
    const link = path.join(directory, "b3code-v2", store);
    yield* fs.makeDirectory(official, { recursive: true });
    yield* fs.makeDirectory(path.dirname(link), { recursive: true });
    yield* fs.symlink(official, link);
    const result = yield* resolveUserDataPath({
      appDataDirectory: directory,
      homeDirectory: directory,
      isDevelopment: false,
    }).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { profile: "written by Electron 44.10.0", marker: "44.10.0" },
  { profile: "with no recorded Electron version", marker: undefined },
])("clears GPU caches $profile once when Electron 44.10.1 starts", ({ marker }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
    for (const name of gpuCacheDirectories) {
      yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
    }
    yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
    yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
    yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
    if (marker !== undefined) {
      yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
    }

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    const survivingCaches: Array<string> = [];
    for (const name of gpuCacheDirectories) {
      if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
    }
    assert.deepStrictEqual(survivingCaches, []);
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
      "profile",
    );
    assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps GPU caches built on the first launch of a fresh install", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const appData = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-fresh-" });
    const userDataPath = path.join(appData, "t3code-v2");

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("retries on the next launch when a GPU cache cannot be removed", () =>
  Effect.gen(function* () {
    const writes: Array<string> = [];
    const fileSystem = FileSystem.makeNoop({
      remove: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "remove",
            pathOrDescriptor: path,
          }),
        ),
      writeFileString: (path) =>
        Effect.sync(() => {
          writes.push(path);
        }),
    });

    yield* clearStaleGpuCaches({ userDataPath: "/profile", electronVersion: "44.10.1" }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );

    assert.deepStrictEqual(writes, []);
  }).pipe(Effect.provide(NodeServices.layer)),
);
