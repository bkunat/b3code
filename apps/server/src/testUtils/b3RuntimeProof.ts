import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  B3_CLI_SESSION_PATH,
  B3_RUNTIME_PROOF_PATH,
  b3RuntimeProof,
  type B3CliGrant,
  decodeB3CliGrant,
  makeB3CliAuthorization,
} from "../b3RuntimeIdentity.ts";

export const testB3Owner = "test-b3-owner";

export const b3ProofFixture = async (
  url: URL,
  request?: { method?: string; headers?: RequestInit["headers"] },
  onGrant?: (grant: B3CliGrant) => void,
) => {
  if (url.pathname === B3_CLI_SESSION_PATH && request !== undefined) {
    return Effect.runPromise(
      Effect.gen(function* () {
        const authorization = yield* makeB3CliAuthorization(testB3Owner);
        const received = new Headers(request.headers).get("authorization") ?? undefined;
        if (request.method === "POST") {
          const raw = yield* authorization.open(received, "issue");
          if (Option.isNone(raw)) return new Response(null, { status: 401 });
          const grant = decodeB3CliGrant(raw.value);
          if (Option.isNone(grant)) return new Response(null, { status: 400 });
          onGrant?.(grant.value);
          return new Response(yield* authorization.seal("synthetic-token"));
        }
        if (request.method === "DELETE" && Option.isSome(yield* authorization.open(received))) {
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 401 });
      }),
    );
  }
  if (url.pathname !== B3_RUNTIME_PROOF_PATH) return undefined;
  const challenge = url.searchParams.get("challenge");
  if (challenge === null) return new Response(null, { status: 400 });
  const proof = await Effect.runPromise(
    b3RuntimeProof(testB3Owner, challenge).pipe(Effect.provide(NodeCrypto.layer)),
  );
  return new Response(proof);
};

export const withB3ProofFixture =
  (
    fetch: typeof globalThis.fetch,
    options?: { readonly skipSession?: boolean; readonly onGrant?: (grant: B3CliGrant) => void },
  ): typeof globalThis.fetch =>
  async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return (
      (await b3ProofFixture(url, options?.skipSession ? undefined : init, options?.onGrant)) ??
      fetch(input, init)
    );
  };
