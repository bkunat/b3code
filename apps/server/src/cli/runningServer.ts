import { type AuthEnvironmentScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import {
  B3_CLI_ROUTE_PREFIX,
  B3RuntimeIdentityError,
  acquireB3CliSession,
  verifyB3Runtime,
} from "../b3RuntimeIdentity.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import {
  clearPersistedServerRuntimeState,
  readLiveServerRuntimeState,
} from "../serverRuntimeState.ts";

export class RunningServerUnreachableError extends Schema.TaggedError<RunningServerUnreachableError>()(
  "RunningServerUnreachableError",
  { origin: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The T3 Code server at ${this.origin} is running but refused the connection, so nothing was changed. Retry, or restart the server and retry.`;
  }
}

export class RunningServerNoReplyError extends Schema.TaggedError<RunningServerNoReplyError>()(
  "RunningServerNoReplyError",
  { origin: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The T3 Code server at ${this.origin} did not reply, so the change may or may not have been made. Check the current state before you retry.`;
  }
}

export type ServerClient = HttpApiClient.ForApi<typeof EnvironmentHttpApi>;

const REQUEST_TIMEOUT = Duration.seconds(30);

/** A short-lived client for a B3 backend verified against this data directory. */
export const serverClient = Effect.fn("RunningServer.serverClient")(function* (
  origin: string,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(running) || running.value.origin !== origin) {
    return yield* new B3RuntimeIdentityError({ origin });
  }
  const ownerId = yield* verifyB3Runtime(running.value);
  return yield* issueVerifiedServerClient(origin, ownerId, scopes);
});

const issueVerifiedServerClient = Effect.fn("RunningServer.issueVerifiedServerClient")(function* (
  origin: string,
  ownerId: string,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const authorization = yield* acquireB3CliSession(origin, ownerId, {
    kind: "environment",
    scopes,
  });
  return yield* HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: origin + B3_CLI_ROUTE_PREFIX,
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.setHeader("authorization", authorization),
    ),
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  );
});

export const guardWritableState = Effect.fn("RunningServer.guardWritableState")(function* (
  statePath: string,
) {
  const running = yield* readLiveServerRuntimeState(statePath);
  if (Option.isSome(running)) {
    yield* verifyB3Runtime(running.value);
    return;
  }
  yield* ServerOwnership.acquireServerOwnership(statePath).pipe(
    Effect.provide(ProcessRunner.layer),
  );
});

// The request never reached a server, so it changed nothing there.
const NOT_CONNECTED_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const systemErrorCode = (error: unknown) =>
  [error, Predicate.hasProperty(error, "cause") ? error.cause : undefined]
    .map((candidate) => (Predicate.hasProperty(candidate, "code") ? candidate.code : undefined))
    .find(Predicate.isString);
const neverConnected = (cause: unknown) => {
  if (!HttpClientError.isHttpClientError(cause) || cause.reason._tag !== "TransportError") {
    return false;
  }
  const code = systemErrorCode(cause.reason.cause);
  return code !== undefined && NOT_CONNECTED_CODES.has(code);
};
const isUnanswered = (cause: unknown) =>
  Cause.isTimeoutError(cause) ||
  (HttpClientError.isHttpClientError(cause) && cause.response === undefined);

/**
 * Makes a change through the running server, so the server applies it and its clients see it.
 * With no server, makes it locally while holding the ownership lock, so none starts midway.
 */
export const changeState = Effect.fn("RunningServer.changeState")(function* <A, E, R, E2, R2>({
  scopes,
  viaServer,
  locally,
}: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly viaServer: (client: ServerClient) => Effect.Effect<A, E, R>;
  readonly locally: Effect.Effect<A, E2, R2>;
}) {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  const changeLocally = <E3>(
    ifServerRuns: (error: ServerOwnership.ServerAlreadyRunningError) => Effect.Effect<never, E3>,
  ) =>
    ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
      Effect.provide(ProcessRunner.layer),
      Effect.catchTags({ ServerAlreadyRunningError: ifServerRuns }),
      Effect.andThen(locally),
      // The lock proves the recorded server is gone; drop its record once the change lands.
      Effect.tap(() => clearPersistedServerRuntimeState(serverRuntimeStatePath)),
      Effect.scoped,
    );

  const running = yield* readLiveServerRuntimeState(serverRuntimeStatePath);
  if (Option.isNone(running)) return yield* changeLocally(Effect.fail);
  const { origin } = running.value;
  const ownerId = yield* verifyB3Runtime(running.value);
  return yield* issueVerifiedServerClient(origin, ownerId, scopes).pipe(
    Effect.flatMap(viaServer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.scoped,
    // A refused connection reached no server, so the lock decides whether one still runs.
    Effect.catchIf(neverConnected, (cause) =>
      changeLocally(() => Effect.fail(new RunningServerUnreachableError({ origin, cause }))),
    ),
    // Once connected, the server may have made the change; writing it again could repeat it.
    Effect.catchIf(isUnanswered, (cause) =>
      Effect.fail(new RunningServerNoReplyError({ origin, cause })),
    ),
  );
});
