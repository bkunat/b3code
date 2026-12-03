import { AuthEnvironmentScope } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse, FetchHttpClient } from "effect/http";
import {
  desktopReadinessProof,
  isValidDesktopReadinessProof,
} from "@t3tools/shared/desktopReadinessProof";
import type { PersistedServerRuntimeState } from "./serverRuntimeState.ts";

export const B3_RUNTIME_PROOF_PATH = "/.well-known/b3/runtime";

export const B3_CLI_ROUTE_PREFIX = "/api/b3/cli";
export const B3_CLI_SESSION_PATH = `${B3_CLI_ROUTE_PREFIX}/session`;
export const B3_CLI_MCP_SESSION_TTL = Duration.hours(8);

const cliGrant = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("environment"),
    scopes: Schema.Array(AuthEnvironmentScope),
  }),
  Schema.Struct({ kind: Schema.Literal("mcp"), label: Schema.String }),
]);
export type B3CliGrant = typeof cliGrant.Type;
const cliGrantJson = Schema.fromJsonString(cliGrant);
export const decodeB3CliGrant = Schema.decodeUnknownOption(cliGrantJson);
const encodeB3CliGrant = Schema.encodeEffect(cliGrantJson);

type CliAuthorizationUse = "session" | "issue";

const cliAuthorizationScheme = "B3-CLI ";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const makeB3CliAuthorization = Effect.fn("b3RuntimeIdentity.cliAuthorization")(function* (
  ownerId: string,
) {
  const digest = yield* Digest.Digest;
  const aead = yield* Aead.Aead;
  const random = yield* SecureRandom.SecureRandom;
  // The random owner ID changes every launch. The domain keeps this key separate from proof HMACs.
  const keyBytes = yield* digest
    .digest(Digest.sha256, textEncoder.encode(`b3-cli-authorization:v1:${ownerId}`))
    .pipe(Effect.orDie);
  const key = yield* Aead.key(Aead.aes256Gcm, keyBytes).pipe(Effect.orDie);
  const nonceLength = Aead.aes256Gcm.nonceLength;

  const seal = Effect.fnUntraced(function* (token: string, use: CliAuthorizationUse = "session") {
    const nonce = yield* random.randomBytes(nonceLength);
    const encrypted = yield* aead
      .encrypt(key, textEncoder.encode(token), { nonce, aad: textEncoder.encode(use) })
      .pipe(Effect.orDie);
    const envelope = new Uint8Array(nonce.length + encrypted.length);
    envelope.set(nonce);
    envelope.set(encrypted, nonce.length);
    return cliAuthorizationScheme + Base64Url.encode(envelope);
  });

  const open = Effect.fnUntraced(function* (
    authorization: string | undefined,
    use: CliAuthorizationUse = "session",
  ) {
    if (authorization === undefined || !authorization.startsWith(cliAuthorizationScheme)) {
      return Option.none<string>();
    }
    const envelope = Base64Url.decode(authorization.slice(cliAuthorizationScheme.length));
    if (envelope._tag === "Failure" || envelope.success.length <= nonceLength) {
      return Option.none<string>();
    }
    return yield* aead
      .decrypt(key, envelope.success.subarray(nonceLength), {
        nonce: envelope.success.subarray(0, nonceLength),
        aad: textEncoder.encode(use),
      })
      .pipe(
        Effect.map((token) => textDecoder.decode(token)),
        Effect.option,
      );
  });

  return { seal, open };
}, Effect.provide(NodeCrypto.layer));

export class B3RuntimeIdentityError extends Schema.TaggedError<B3RuntimeIdentityError>()(
  "B3RuntimeIdentityError",
  { origin: Schema.String },
) {
  override get message(): string {
    return `The server at ${this.origin} could not prove that it is the B3 Code owner of this data directory.`;
  }
}

export const b3RuntimeProof = (ownerId: string, challenge: string) =>
  desktopReadinessProof(ownerId, `b3-runtime:${challenge}`);

export const verifyB3Runtime = Effect.fn("b3RuntimeIdentity.verify")(function* (
  state: PersistedServerRuntimeState,
) {
  const refused = new B3RuntimeIdentityError({ origin: state.origin });
  if (state.ownerId === undefined) return yield* refused;
  const origin = URL.parse(state.origin);
  if (origin === null || origin.protocol !== "http:" || !isLocalLoopbackHost(origin.hostname)) {
    return yield* refused;
  }
  const ownerId = state.ownerId;
  const challenge = yield* (yield* SecureRandom.SecureRandom)
    .uuidV4()
    .pipe(Effect.mapError(() => refused));
  const url = new URL(B3_RUNTIME_PROOF_PATH, origin);
  url.searchParams.set("challenge", challenge);
  const proof = yield* HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.timeout("3 seconds"),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.mapError(() => refused),
  );
  if (!(yield* isValidDesktopReadinessProof(ownerId, `b3-runtime:${challenge}`, proof))) {
    return yield* refused;
  }
  return ownerId;
}, Effect.provide(NodeCrypto.layer));

export const acquireB3CliSession = Effect.fn("b3RuntimeIdentity.acquireCliSession")(function* (
  origin: string,
  ownerId: string,
  grant: B3CliGrant,
) {
  const authorization = yield* makeB3CliAuthorization(ownerId);
  const url = new URL(B3_CLI_SESSION_PATH, origin);
  const request = yield* authorization.seal(
    yield* encodeB3CliGrant(grant).pipe(Effect.orDie),
    "issue",
  );
  const execute = (request: HttpClientRequest.HttpClientRequest) =>
    HttpClient.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout("5 seconds"),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    );
  return yield* Effect.acquireRelease(
    Effect.gen(function* () {
      const response = yield* execute(
        HttpClientRequest.post(url).pipe(HttpClientRequest.setHeader("authorization", request)),
      );
      const sealed = yield* response.text;
      if (Option.isNone(yield* authorization.open(sealed))) {
        return yield* new B3RuntimeIdentityError({ origin });
      }
      return sealed;
    }),
    (sealed) =>
      execute(
        HttpClientRequest.delete(url).pipe(HttpClientRequest.setHeader("authorization", sealed)),
      ).pipe(Effect.ignore),
  );
});
