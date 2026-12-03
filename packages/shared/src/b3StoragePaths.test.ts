// @effect-diagnostics nodeBuiltinImport:off -- Exercise the pre-ready native filesystem guard with real hard links and symlinks.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { assertB3StoragePaths, b3ServerStoragePaths } from "./b3StoragePaths.ts";

it("checks every writable database and its sidecars for hard links", () => {
  using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "b3-hardlinks-"));
  const b3Home = NodePath.join(home.path, ".b3code");
  const stateDir = NodePath.join(b3Home, "userdata");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  const original = NodePath.join(home.path, "external.sqlite");
  NodeFS.writeFileSync(original, "synthetic SQLite data");

  for (const database of ["statev2.sqlite", "server-owner.sqlite"]) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const alias = NodePath.join(stateDir, database + suffix);
      NodeFS.linkSync(original, alias);
      expect(() => assertB3StoragePaths(b3ServerStoragePaths(b3Home, stateDir), home.path)).toThrow(
        /SQLite file has multiple hard links/,
      );
      NodeFS.unlinkSync(alias);
    }
  }
});

it("allows broken official links and rejects dangling B3 destinations", () => {
  using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "b3-dangling-"));
  const officialHome = NodePath.join(home.path, ".t3", "userdata");
  const b3Home = NodePath.join(home.path, ".b3code");
  const stateDir = NodePath.join(b3Home, "userdata");
  const missing = NodePath.join(home.path, "missing");
  NodeFS.mkdirSync(officialHome, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.symlinkSync(missing, NodePath.join(officialHome, "settings.json"), "file");

  const validate = () => assertB3StoragePaths(b3ServerStoragePaths(b3Home, stateDir), home.path);
  expect(validate).not.toThrow();
  NodeFS.symlinkSync(missing, NodePath.join(stateDir, "settings.json"), "file");
  expect(validate).toThrow(/uses a dangling symlink/);
});

it("rejects B3 preference links that lead to the same external files as T3 preferences", () => {
  using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "b3-pref-alias-"));
  const officialHome = NodePath.join(home.path, "custom-t3");
  const officialStateDir = NodePath.join(officialHome, "userdata");
  const b3Home = NodePath.join(home.path, ".b3code");
  const stateDir = NodePath.join(b3Home, "userdata");
  NodeFS.mkdirSync(officialStateDir, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });
  const validate = () =>
    assertB3StoragePaths(
      b3ServerStoragePaths(b3Home, stateDir),
      home.path,
      undefined,
      officialHome,
    );

  for (const name of ["desktop-settings.json", "client-settings.json"]) {
    const preferences = NodePath.join(home.path, name);
    const destination = NodePath.join(stateDir, name);
    NodeFS.writeFileSync(preferences, "{}");
    NodeFS.symlinkSync(preferences, NodePath.join(officialStateDir, name), "file");
    NodeFS.symlinkSync(preferences, destination, "file");
    expect(validate).toThrow(/overlaps official T3 Code storage/);
    NodeFS.unlinkSync(destination);
  }
});
