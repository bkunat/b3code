import * as NodePath from "@effect/platform-node/NodePath";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Electron from "electron";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { listen } from "./DesktopStartupRecovery.ts";
import * as DesktopState from "./DesktopState.ts";

const recoveryFailure = {
  _tag: "Failing",
  reason: "Server failed before readiness",
  managedPolicy: false,
  output: "Failure details",
} as const;

const recoveryEnvironment = Layer.mergeAll(
  DesktopEnvironment.layer({
    dirname: "/test/B3 Code.app/Contents/Resources/app.asar/apps/desktop/dist-electron",
    homeDirectory: "/test",
    appVersion: "0.1.3",
    platform: "darwin",
    processArch: "arm64",
    appPath: "/test/B3 Code.app/Contents/Resources/app.asar",
    resourcesPath: "/test/B3 Code.app/Contents/Resources",
    isPackaged: true,
    runningUnderArm64Translation: false,
  }).pipe(Layer.provide(Layer.mergeAll(NodePath.layerPosix, DesktopConfig.layerTest({})))),
  Layer.mock(ElectronTheme.ElectronTheme)({
    shouldUseDarkColors: Effect.succeed(false),
  }),
);

it.effect.each([
  { visible: false, started: false, closeMain: false },
  { visible: true, started: false, closeMain: false },
  { visible: true, started: true, closeMain: false },
  { visible: true, started: false, closeMain: true },
])("closes recovery safely with closeMain=$closeMain", ({ visible, started, closeMain }) =>
  Effect.gen(function* () {
    const inspected = yield* Queue.unbounded<void>();
    const shown = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const shouldRecover = !visible || !started;
    let windowCreated: ((event: unknown, window: Electron.BrowserWindow) => void) | undefined;
    const mainListeners = new Map<string, () => void>();
    let mainVisible = visible;
    const main = {
      isDestroyed: () => false,
      isVisible: () => mainVisible,
      on: (event: string, listener: () => void) => mainListeners.set(event, listener),
    } as unknown as Electron.BrowserWindow;
    const mainRef = yield* Ref.make(Option.some(main));
    const recovery = {
      isDestroyed: () => false,
      close: () => Deferred.doneUnsafe(closed, Effect.void),
      loadURL: () => {
        Deferred.doneUnsafe(shown, Effect.void);
        return Promise.resolve();
      },
      once: () => {},
      webContents: { setWindowOpenHandler: () => {}, on: () => {} },
    } as unknown as Electron.BrowserWindow;
    const state = yield* DesktopState.DesktopState;
    if (started) yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
    yield* listen.pipe(
      Effect.provide(
        Layer.mergeAll(
          recoveryEnvironment,
          Layer.mock(ElectronApp.ElectronApp)({
            on: (event, listener) =>
              Effect.sync(() => {
                if (event === "browser-window-created") {
                  windowCreated = listener as unknown as typeof windowCreated;
                }
              }),
          }),
          Layer.mock(ElectronShell.ElectronShell)({}),
          Layer.mock(ElectronWindow.ElectronWindow)({
            main: Effect.gen(function* () {
              const window = yield* Ref.get(mainRef);
              yield* Queue.offer(inspected, undefined);
              return window;
            }),
            create: () => Effect.succeed(recovery),
          }),
        ),
      ),
    );
    windowCreated?.({}, main);
    if (started) yield* Queue.take(inspected);
    yield* SubscriptionRef.set(state.primaryBackendStartup, recoveryFailure);
    yield* Queue.take(inspected);
    if (shouldRecover) yield* Deferred.await(shown);
    if (closeMain) yield* Ref.set(mainRef, Option.none());
    yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
    yield* Queue.take(inspected);
    expect(yield* Deferred.isDone(shown)).toBe(shouldRecover);
    if (!shouldRecover) return;
    if (closeMain || !visible) {
      expect(yield* Deferred.isDone(closed)).toBe(false);
      if (closeMain) yield* Ref.set(mainRef, Option.some(main));
      mainVisible = true;
      const show = mainListeners.get("show");
      expect(show).toBeDefined();
      show!();
    }
    yield* Deferred.await(closed);
  }).pipe(Effect.scoped, Effect.provide(DesktopState.layer)),
);

it.effect("shows local logs and lets the user copy details or quit", () =>
  Effect.gen(function* () {
    const rendered = yield* Deferred.make<string>();
    const copied = yield* Deferred.make<string>();
    const quit = yield* Deferred.make<void>();
    let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
    const recovery = {
      isDestroyed: () => false,
      loadURL: (url: string) => {
        Deferred.doneUnsafe(rendered, Effect.succeed(decodeURIComponent(url)));
        return Promise.resolve();
      },
      once: () => {},
      webContents: {
        setWindowOpenHandler: () => {},
        on: (_event: string, listener: typeof navigate) => {
          navigate = listener;
        },
      },
    } as unknown as Electron.BrowserWindow;
    const state = yield* DesktopState.DesktopState;
    yield* listen.pipe(
      Effect.provide(
        Layer.mergeAll(
          recoveryEnvironment,
          Layer.mock(ElectronApp.ElectronApp)({
            on: () => Effect.void,
            quit: Deferred.succeed(quit, undefined).pipe(Effect.asVoid),
          }),
          Layer.mock(ElectronShell.ElectronShell)({
            copyText: (value) => Deferred.succeed(copied, value).pipe(Effect.asVoid),
          }),
          Layer.mock(ElectronWindow.ElectronWindow)({
            main: Effect.succeedNone,
            create: () => Effect.succeed(recovery),
          }),
        ),
      ),
    );
    yield* SubscriptionRef.set(state.primaryBackendStartup, recoveryFailure);
    const html = yield* Deferred.await(rendered);
    expect(html).toContain("/test/.b3code/userdata/logs");
    expect(html).toContain("Failure details");
    const links = Array.from(html.matchAll(/href="([^"]+)"/g), ([, href]) => href);
    expect(links).toEqual([
      "https://startup-recovery.invalid/copy",
      "https://startup-recovery.invalid/quit",
    ]);
    expect(navigate).toBeDefined();
    navigate!({ preventDefault: () => {} }, links[0]!);
    expect(yield* Deferred.await(copied)).toContain("Failure details");
    navigate!({ preventDefault: () => {} }, links[1]!);
    yield* Deferred.await(quit);
  }).pipe(Effect.scoped, Effect.provide(DesktopState.layer)),
);
