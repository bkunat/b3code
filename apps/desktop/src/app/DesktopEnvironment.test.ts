import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.b3code/dev");
      assert.equal(production.stateDir, "/Users/alice/.b3code/userdata");
    }),
  );

  it.effect("uses T3CODE_HOME solely as the packaged Mac preference source", () =>
    Effect.gen(function* () {
      const packaged = { isPackaged: true };
      const stock = yield* makeEnvironment(packaged);
      const custom = yield* makeEnvironment(packaged, { T3CODE_HOME: "~/custom-t3" });
      const disposable = yield* makeEnvironment(packaged, { B3CODE_HOME: "~/smoke" });
      const development = yield* makeEnvironment({}, { T3CODE_HOME: "~/custom-t3" });
      assert.equal(stock.officialPreferencesStateDir, "/Users/alice/.t3/userdata");
      assert.equal(custom.officialPreferencesStateDir, "/Users/alice/custom-t3/userdata");
      assert.equal(custom.stateDir, "/Users/alice/.b3code/userdata");
      assert.equal(disposable.officialPreferencesStateDir, undefined);
      assert.equal(development.officialPreferencesStateDir, undefined);
    }),
  );

  it.effect("rejects a B3 database symlink into a custom T3 home during preflight", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "b3-storage-preflight-" });
      const officialHome = path.join(homeDirectory, "custom-official");
      const b3Home = path.join(homeDirectory, ".b3code");
      const officialDb = path.join(officialHome, "userdata", "statev2.sqlite");
      yield* fs.makeDirectory(path.dirname(officialDb), { recursive: true });
      yield* fs.makeDirectory(path.join(b3Home, "userdata"), { recursive: true });
      yield* fs.writeFileString(officialDb, "synthetic T3 database");
      yield* fs.symlink(officialDb, path.join(b3Home, "userdata", "statev2.sqlite"));
      const error = yield* makeEnvironment(
        { homeDirectory, isPackaged: true },
        { T3CODE_HOME: officialHome },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "DesktopStoragePathError");
      assert.equal(yield* fs.readFileString(officialDb), "synthetic T3 database");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
