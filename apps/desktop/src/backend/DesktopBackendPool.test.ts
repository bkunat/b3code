import { assert, describe, it } from "@effect/vitest";
import { SERVER_EXIT_CODE_STATE_DIR_OWNED } from "@t3tools/contracts";
import {
  DESKTOP_READINESS_CHALLENGE_PARAM,
  DESKTOP_READINESS_PROOF_PATH,
} from "@t3tools/shared/desktopReadinessProof";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import type { DesktopBackendStartConfig } from "./DesktopBackendManager.ts";

// Models the spawner's release for a backend that ignores SIGTERM, without OS signals.
const makeFakeBackendProcess = Effect.fn("test.makeFakeBackendProcess")(function* () {
  const started = yield* Deferred.make<void>();
  const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
  const signals = yield* Queue.unbounded<"SIGTERM" | "SIGKILL">();
  let running = false;
  const killWait = Duration.seconds(1);
  const exit = Effect.sync(() => {
    running = false;
  }).pipe(Effect.andThen(Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0))), Effect.asVoid);
  const layer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand") {
          return yield* Effect.die("Expected a standard backend command");
        }
        const terminateGrace = Duration.fromInputUnsafe(command.options.forceKillAfter ?? 0);
        running = true;
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Queue.offer(signals, "SIGTERM");
            yield* Effect.sleep(terminateGrace);
            yield* Queue.offer(signals, "SIGKILL");
            yield* Effect.sleep(killWait);
            yield* exit;
          }),
        );
        yield* Deferred.succeed(started, undefined);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(123),
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          exitCode: Deferred.await(exited),
          exitStatus: Effect.map(Deferred.await(exited), (code) => ({
            _tag: "Exited",
            code,
          })),
          isRunning: Effect.sync(() => running),
          kill: () => exit,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );
  return {
    layer,
    started: Deferred.await(started),
    signals,
    isRunning: Effect.sync(() => running),
    killWait,
  };
});

const runningConfig = {
  executablePath: "/electron",
  args: [],
  entryPath: "/server/bin.mjs",
  cwd: "/server",
  env: {},
  bootstrap: {
    mode: "desktop",
    noBrowser: true,
    port: 3774,
    t3Home: "/test-home",
    host: "127.0.0.1",
    desktopBootstrapToken: "token",
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  },
  bootstrapDelivery: "fd3",
  extendEnv: false,
  httpBaseUrl: new URL("http://127.0.0.1:3774"),
  captureOutput: false,
  preflightFailure: Option.none(),
} satisfies DesktopBackendStartConfig;

function layerPool(
  labelRef: Ref.Ref<string>,
  options: {
    readonly config?: DesktopBackendStartConfig;
    readonly fileSystem?: Partial<FileSystem.FileSystem>;
    readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly httpClient?: HttpClient.HttpClient;
    readonly onReady?: (baseUrl: URL) => Effect.Effect<void>;
    readonly onOwnershipConflict?: (title: string, details: string) => Effect.Effect<void>;
    readonly quit?: Effect.Effect<void>;
    readonly backend?: Effect.Success<ReturnType<typeof makeFakeBackendProcess>>;
  } = {},
): Layer.Layer<DesktopBackendPool.DesktopBackendPool> {
  return DesktopBackendPool.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: "/test-home",
          platform: "linux",
          processArch: "x64",
          appVersion: "1.2.3",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(Path.layer, DesktopConfig.layerTest({ B3CODE_HOME: "/test-home" })),
          ),
          Layer.orDie,
        ),
        FileSystem.layerNoop(options.fileSystem ?? { exists: () => Effect.succeed(true) }),
        Path.layer,
        options.backend?.layer ??
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            options.spawner ??
              ChildProcessSpawner.make(() => Effect.die("unexpected child process spawn")),
          ),
        Layer.succeed(
          HttpClient.HttpClient,
          options.httpClient ??
            HttpClient.make((request) =>
              options.backend === undefined
                ? Effect.die("unexpected HTTP request")
                : Effect.succeed(
                    HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })),
                  ),
            ),
        ),
        Layer.succeed(DesktopObservability.DesktopBackendOutputLogFactory, {
          forInstance: () =>
            Effect.succeed({
              beginSession: () => Effect.void,
              writeOutputChunk: () => Effect.void,
              persistFailureSnapshot: () => Effect.void,
              persistFailure: () => Effect.void,
              discardSession: Effect.void,
            } satisfies DesktopObservability.DesktopBackendOutputLogShape),
        } satisfies DesktopObservability.DesktopBackendOutputLogFactory["Service"]),
        Layer.succeed(DesktopTelemetryPublisher.DesktopTelemetryPublisher, {
          latest: Effect.succeedNone,
          changes: Stream.empty,
          encoded: Stream.empty,
          handleControlForSource: () => Effect.void,
          removeControlSource: () => Effect.void,
          publishUpdateReport: () => Effect.void,
          updateRequests: Stream.empty,
          updateCommits: Stream.empty,
          updateCancellations: Stream.empty,
        }),
        DesktopBrowserHost.layer,
        Layer.succeed(DesktopBackendConfiguration.DesktopBackendConfiguration, {
          resolvePrimary:
            options.config === undefined
              ? Effect.die("unexpected primary config resolve")
              : Effect.succeed(options.config),
          resolvePrimaryLabel: Ref.get(labelRef),
          resolveWsl: () => Effect.die("unexpected WSL config resolve"),
          currentBootstrapToken: Effect.die("unexpected bootstrap token read"),
        } satisfies DesktopBackendConfiguration.DesktopBackendConfiguration["Service"]),
        DesktopAppSettings.layerTest(),
        DesktopState.layer,
        DesktopWslEnvironment.layerTest(),
        Layer.succeed(ElectronDialog.ElectronDialog, {
          pickFolder: () => Effect.die("unexpected folder picker"),
          pickFiles: () => Effect.die("unexpected file picker"),
          showMessageBox: () => Effect.die("unexpected message box"),
          showErrorBox:
            options.onOwnershipConflict ?? (() => Effect.die("unexpected ownership conflict")),
        } satisfies ElectronDialog.ElectronDialog["Service"]),
        Layer.mock(ElectronApp.ElectronApp, {
          quit: options.quit ?? Effect.die("unexpected app quit"),
        }),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          createMain: Effect.die("unexpected window create"),
          ensureMain: Effect.die("unexpected window ensure"),
          revealOrCreateMain: Effect.die("unexpected window reveal"),
          activate: Effect.die("unexpected window activate"),
          createMainIfBackendReady: Effect.die("unexpected window create"),
          showConnectingSplash: Effect.void,
          handleBackendReady: (url) => options.onReady?.(url) ?? Effect.void,
          handleBackendNotReady: Effect.void,
          flushMainWindowBounds: Effect.void,
          prepareCaptureReveal: Effect.void,
          dispatchMenuAction: () => Effect.die("unexpected menu action"),
          dispatchSnapShotEvent: () => Effect.void,
          zoomMain: () => Effect.die("unexpected zoom"),
          runMainContentsCommand: () => Effect.die("unexpected main contents command"),
          syncAppearance: Effect.void,
        } satisfies DesktopWindow.DesktopWindow["Service"]),
      ),
    ),
  );
}

const markerPath = "/test-home/runtime/desktop-update-in-progress";
const runtimePath = "/test-home/userdata/server-runtime.json";

const makePrimaryProcess = Effect.fn("test.makePrimaryProcess")(function* () {
  const started = yield* Deferred.make<void>();
  const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
  const startCount = yield* Ref.make(0);
  const finish = (code: number) =>
    Deferred.succeed(exited, ChildProcessSpawner.ExitCode(code)).pipe(Effect.asVoid);
  const exitCode = Deferred.await(exited);
  const spawner = ChildProcessSpawner.make(() =>
    Effect.gen(function* () {
      yield* Ref.update(startCount, (count) => count + 1);
      yield* Effect.addFinalizer(() => finish(0));
      yield* Deferred.succeed(started, undefined);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(123),
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        exitCode,
        exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
        isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
        kill: () => finish(0),
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  return { spawner, started: Deferred.await(started), startCount: Ref.get(startCount), finish };
});

describe("DesktopBackendPool", () => {
  it.effect(
    "waits for the native loopback proof and leaves the upstream update handoff alone",
    () =>
      Effect.gen(function* () {
        const backend = yield* makePrimaryProcess();
        const rejectedProof = yield* Deferred.make<void>();
        const openedWindow = yield* Deferred.make<string>();
        const readyProof = yield* Ref.make(false);
        const updateAccess: string[] = [];
        const requests: string[] = [];
        const proofPath = `${DESKTOP_READINESS_PROOF_PATH}?${DESKTOP_READINESS_CHALLENGE_PARAM}=primary-launch`;

        const layer = layerPool(Ref.makeUnsafe("Local"), {
          spawner: backend.spawner,
          config: {
            ...runningConfig,
            readinessProbe: Effect.succeed({
              path: proofPath,
              accept: (body) =>
                body === "own-launch-proof"
                  ? Effect.succeed(true)
                  : Deferred.succeed(rejectedProof, undefined).pipe(Effect.as(false)),
            }),
          },
          httpClient: HttpClient.make((request) =>
            Ref.get(readyProof).pipe(
              Effect.map((ready) => {
                requests.push(request.url);
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(ready ? "own-launch-proof" : "foreign-response"),
                );
              }),
            ),
          ),
          fileSystem: {
            exists: (path) => Effect.succeed(path === runningConfig.entryPath),
            readFileString: (path) =>
              Effect.sync(() => {
                updateAccess.push(path);
                return path === markerPath ? '{"startedAt":0,"expiresAt":60000}' : "";
              }),
            remove: (path) =>
              Effect.sync(() => {
                updateAccess.push(path);
              }),
            writeFileString: (path) =>
              Effect.sync(() => {
                updateAccess.push(path);
              }),
          },
          onReady: (url) => Deferred.succeed(openedWindow, url.origin).pipe(Effect.asVoid),
        });

        yield* Effect.gen(function* () {
          const pool = yield* DesktopBackendPool.DesktopBackendPool;
          const primary = yield* pool.primary;
          yield* primary.start;
          yield* Deferred.await(rejectedProof);
          assert.isFalse((yield* primary.snapshot).ready);
          assert.isFalse(yield* Deferred.isDone(openedWindow));

          yield* Ref.set(readyProof, true);
          yield* TestClock.adjust(Duration.millis(100));
          assert.equal(yield* Deferred.await(openedWindow), runningConfig.httpBaseUrl.origin);
          assert.isTrue((yield* primary.snapshot).ready);
          assert.deepEqual(requests, [
            new URL(proofPath, runningConfig.httpBaseUrl).href,
            new URL(proofPath, runningConfig.httpBaseUrl).href,
          ]);

          yield* primary.stop();
          assert.isEmpty(updateAccess);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("reports the existing server and quits when the child loses the home lock", () =>
    Effect.gen(function* () {
      const backend = yield* makePrimaryProcess();
      const quitting = yield* Deferred.make<void>();
      const events: string[] = [];
      const layer = layerPool(Ref.makeUnsafe("Local"), {
        config: runningConfig,
        spawner: backend.spawner,
        httpClient: HttpClient.make(() => Effect.never),
        fileSystem: {
          exists: (path) => Effect.succeed(path === runningConfig.entryPath),
          readFileString: (path) =>
            Effect.sync(() => {
              assert.equal(path, runtimePath);
              return JSON.stringify({ pid: process.pid, port: 4567, serviceManaged: true });
            }),
        },
        onReady: () => Effect.die("a conflicting backend cannot be ready"),
        onOwnershipConflict: (_title, details) =>
          Effect.sync(() => {
            assert.include(details, `PID ${process.pid}, port 4567`);
            events.push("ownership conflict");
          }),
        quit: Effect.sync(() => {
          events.push("quit");
        }).pipe(Effect.andThen(Deferred.succeed(quitting, undefined)), Effect.asVoid),
      });

      yield* Effect.gen(function* () {
        const pool = yield* DesktopBackendPool.DesktopBackendPool;
        const primary = yield* pool.primary;
        yield* primary.start;
        yield* backend.started;
        yield* backend.finish(SERVER_EXIT_CODE_STATE_DIR_OWNED);
        yield* Deferred.await(quitting);

        const snapshot = yield* primary.snapshot;
        assert.isFalse(snapshot.ready);
        assert.isFalse(snapshot.desiredRunning);
        assert.isFalse(snapshot.restartScheduled);
        assert.isTrue(Option.isNone(snapshot.activePid));
        assert.deepEqual(events, ["ownership conflict", "quit"]);
        assert.equal(yield* backend.startCount, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("unregister during pool quit does not interrupt sibling stops", () =>
    Effect.gen(function* () {
      const backend = yield* makeFakeBackendProcess();
      yield* Effect.gen(function* () {
        const pool = yield* DesktopBackendPool.DesktopBackendPool;
        const id = DesktopBackendPool.BackendInstanceId("secondary");
        const ready = yield* Deferred.make<void>();
        const siblingStarted = yield* Deferred.make<void>();
        const finishSibling = yield* Deferred.make<void>();
        let siblingCompleted = false;
        const instance = yield* pool.register({
          id,
          label: Effect.succeed("Secondary"),
          configResolve: Effect.succeed(runningConfig),
          onReady: () => Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
        });
        yield* instance.start;
        yield* backend.started;
        yield* Deferred.await(ready);
        const quitFiber = yield* Effect.all(
          [
            instance.stop({ timeout: Duration.seconds(5) }),
            Deferred.succeed(siblingStarted, undefined).pipe(
              Effect.andThen(Deferred.await(finishSibling)),
              Effect.andThen(
                Effect.sync(() => {
                  siblingCompleted = true;
                }),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* Deferred.await(siblingStarted);
        assert.equal(yield* Queue.take(backend.signals), "SIGTERM");
        const unregisterFiber = yield* pool.unregister(id).pipe(Effect.forkChild);
        yield* TestClock.adjust(Duration.seconds(5));
        assert.equal(yield* Queue.take(backend.signals), "SIGKILL");
        assert.isUndefined(quitFiber.pollUnsafe());
        assert.isUndefined(unregisterFiber.pollUnsafe());
        assert.isTrue(yield* backend.isRunning);
        yield* TestClock.adjust(backend.killWait);
        yield* Fiber.join(unregisterFiber);
        yield* Deferred.succeed(finishSibling, undefined);
        yield* Fiber.join(quitFiber);

        assert.isTrue(siblingCompleted);
        assert.isFalse(yield* backend.isRunning);
        assert.isTrue(Option.isNone((yield* instance.snapshot).activePid));
        assert.isTrue(Option.isNone(yield* pool.get(id)));
      }).pipe(Effect.provide(layerPool(Ref.makeUnsafe("Local"), { backend })));
    }),
  );

  it.effect("unregister stops the registered instance", () =>
    Effect.gen(function* () {
      const id = DesktopBackendPool.BackendInstanceId("secondary");
      const pool = yield* DesktopBackendPool.DesktopBackendPool;
      const instance = yield* pool.register({
        id,
        label: Effect.succeed("Secondary"),
        configResolve: Effect.succeed({
          ...runningConfig,
          preflightFailure: Option.some({ reason: "secondary starting", fatal: false }),
        }),
      });
      yield* instance.start;
      assert.equal((yield* instance.snapshot).restartScheduled, true);

      yield* pool.unregister(id);

      const stopped = yield* instance.snapshot;
      assert.equal(stopped.desiredRunning, false);
      assert.equal(stopped.restartScheduled, false);
      assert.equal(Option.isNone(yield* pool.get(id)), true);
    }).pipe(Effect.provide(layerPool(Ref.makeUnsafe("Local")))),
  );
});
