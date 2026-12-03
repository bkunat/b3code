import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { HttpClient } from "effect/http";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import * as PeerLinks from "../PeerLinks.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

const environmentId = EnvironmentId.make("environment-local");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const layerTestHost = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

/** A real orchestrator on an in-memory database, with a capturing provider. */
const layerOrchestration = (
  name: string,
  workspace: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn: Effect.Effect<void>,
) => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name,
      runtimePolicyOverride: {
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
      },
    },
    ProviderAdapterRegistry.layerSingle(
      makeCapturingCodexAdapter(captured, {
        response: `${name} replied.`,
        modelSelection,
        holdTurn,
      }),
    ),
    { databaseLayer: layerDatabase },
  );
  return ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
  );
};

const makeLocalHandoff = Effect.fn("test.makeLocalHandoff")(function* (
  workspace: string,
  holdTurn: Effect.Effect<void>,
) {
  const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const context = yield* Layer.build(
    ThreadHandoff.layer.pipe(
      Layer.provideMerge(layerOrchestration("local", workspace, turns, holdTurn)),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(PeerForwarding.PeerForwarding)({}),
          Layer.mock(PeerLinks.PeerLinks)({}),
          Layer.mock(HandoffGit.HandoffGit)({}),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("Local handoff tests do not use HTTP")),
          ),
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
      ),
    ),
  );
  return {
    orchestrator: Context.get(context, Orchestrator.OrchestratorV2),
    handoff: Context.get(context, ThreadHandoff.ThreadHandoff),
  };
});

const threadId = ThreadId.make("thread:laptop-login");

const seedThread = (
  local: Effect.Success<ReturnType<typeof makeLocalHandoff>>,
  workspace: string,
) =>
  Effect.gen(function* () {
    yield* local.orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:create:laptop-login"),
      threadId,
      projectId: ProjectId.make("project:laptop"),
      title: "Flaky login test",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: workspace,
    });
    yield* local.orchestrator.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:send:laptop-login"),
      threadId,
      messageId: MessageId.make("message:laptop-login:1"),
      text: "LAPTOP_QUESTION: why does the login test flake?",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
    yield* idle(local.orchestrator, threadId);
  });

/** The thread's projection once `done` holds, read after each of its events. */
const until = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  id: ThreadId,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
) =>
  orchestrator.streamStoredEvents.pipe(
    Stream.filter((stored) => stored.event.threadId === id),
    Stream.mapEffect(() => orchestrator.getThreadProjection(id)),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );

const idle = (orchestrator: Orchestrator.OrchestratorV2["Service"], id: ThreadId) =>
  until(
    orchestrator,
    id,
    (projection) =>
      projection.runs.length > 0 &&
      projection.runs.every(
        (run) => !["queued", "starting", "running", "waiting", "preparing"].includes(run.status),
      ),
  );

it.live("a restart does not settle turns that ended before it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-local-" });
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLocalHandoff(workspace, Queue.take(releases));
      // History from before the restart: one finished turn, no move.
      yield* Queue.offer(releases, undefined);
      yield* seedThread(a, workspace);
      // A finished turn writes two terminal run updates; both belong to the history.
      yield* a.orchestrator.streamStoredEvents.pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "run.updated" && stored.event.payload.status === "completed",
        ),
        Stream.take(2),
        Stream.runDrain,
        Effect.orDie,
      );

      let turnEnded = false;
      const settles = yield* Queue.unbounded<{ readonly afterNewTurn: boolean }>();
      const tracer = Tracer.make({
        span: (options) => {
          if (options.name === "ThreadHandoff.settle") {
            Queue.offerUnsafe(settles, { afterNewTurn: turnEnded });
          }
          return new Tracer.NativeSpan(options);
        },
      });
      yield* a.handoff.start_().pipe(Effect.withTracer(tracer));
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:after-restart"),
        threadId,
        messageId: MessageId.make("message:after-restart"),
        text: "One more turn after the restart.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      );
      turnEnded = true;
      yield* Queue.offer(releases, undefined);
      yield* idle(a.orchestrator, threadId);
      // Only the turn that ended after start_ should be settled, not the replayed history.
      expect(yield* Queue.take(settles)).toEqual({ afterNewTurn: true });
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("settling a thread with no move reads no runs or messages", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-local-" });
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLocalHandoff(workspace, Queue.take(releases));
      yield* Queue.offer(releases, undefined);
      yield* seedThread(a, workspace);
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBe(undefined);

      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      // Every turn that ends settles its thread; a thread with no move should only read its shell.
      yield* a.handoff.settle(threadId).pipe(Effect.withTracer(tracer));
      const queries = spans
        .map((span) => span.attributes.get("db.query.text"))
        .filter((query): query is string => typeof query === "string");
      expect(queries.length).toBeGreaterThan(0);
      expect(queries.filter((query) => /projection_(runs|messages)\b/.test(query))).toEqual([]);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);
