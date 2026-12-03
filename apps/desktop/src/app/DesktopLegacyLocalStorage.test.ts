import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyLocalStorage from "./DesktopLegacyLocalStorage.ts";
import { resolveUserDataPath } from "./DesktopUserData.ts";

vi.mock("./chromiumLocalStorage.ts", () => ({
  readChromiumLocalStorage: (directory: string) =>
    Effect.succeed(new Map([["legacy-key", directory]])),
}));

const applicationSupport = "/Users/alice/Library/Application Support";
const v1AlphaStorage = `${applicationSupport}/T3 Code (Alpha)/Local Storage/leveldb`;
const v1Storage = `${applicationSupport}/t3code/Local Storage/leveldb`;

it.effect.each([
  {
    name: "imports V1 storage into the default production profile",
    override: undefined,
    directoryProbes: [v1AlphaStorage, v1Storage],
    imported: Option.some({ "legacy-key": v1AlphaStorage }),
    markers: [`${applicationSupport}/b3code-v2/v1-local-storage-imported`],
  },
  {
    name: "leaves the account's V1 storage unread with an explicit B3 profile",
    override: "/isolated/electron-profile",
    directoryProbes: [],
    imported: Option.none(),
    markers: [],
  },
])("$name", ({ override, directoryProbes, imported, markers }) => {
  const probed: string[] = [];
  const written: string[] = [];
  const fileSystem = FileSystem.layerNoop({
    exists: () => Effect.succeed(false),
    readDirectory: (directory) =>
      Effect.sync(() => {
        probed.push(directory);
        return [];
      }),
    writeFileString: (file) =>
      Effect.sync(() => {
        written.push(file);
      }),
  });
  const environment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/dist-electron",
    homeDirectory: "/Users/alice",
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/Applications/B3 Code.app/Contents/Resources/app.asar",
    isPackaged: true,
    resourcesPath: "/Applications/B3 Code.app/Contents/Resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePath.layerPosix,
        DesktopConfig.layerTest({
          B3CODE_ELECTRON_USER_DATA: override,
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const desktop = yield* DesktopEnvironment.DesktopEnvironment;
    const storage = yield* DesktopLegacyLocalStorage.DesktopLegacyLocalStorage;
    yield* storage.load(yield* resolveUserDataPath(desktop));
    assert.deepEqual(probed, directoryProbes);
    assert.deepEqual(yield* storage.take, imported);
    assert.isEmpty(written);
    yield* storage.complete;
    assert.deepEqual(written, markers);
  }).pipe(
    Effect.provide(
      DesktopLegacyLocalStorage.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(environment, fileSystem, NodePath.layerPosix)),
      ),
    ),
  );
});
