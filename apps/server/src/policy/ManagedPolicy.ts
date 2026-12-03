/**
 * ManagedPolicy - the administrator's machine-wide policy file, read once at startup. A file this
 * build cannot fully enforce stops the server instead of leaving it looking managed.
 *
 * @module ManagedPolicy
 */
import * as NodeModule from "node:module";

import {
  ManagedPolicyDocument,
  type ManagedPolicyClient,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  ManagedPolicyFileError,
  managedPolicyPath,
  layerWindowsRegistry,
  readManagedPolicy,
  readManagedPolicyFile,
} from "@t3tools/shared/managedPolicyFile";

import * as ManagedProviders from "./managedProviders.ts";
import * as ManagedSettings from "./managedSettings.ts";

export type EffectivePolicyDocument = Omit<ManagedPolicyDocument, "limits"> & {
  readonly limits: Omit<NonNullable<ManagedPolicyDocument["limits"]>, "clients"> & {
    readonly clients: ReadonlyArray<ManagedPolicyClient>;
  };
};

export class ManagedPolicy extends Context.Service<
  ManagedPolicy,
  {
    /** Where the policy is read from, whether or not a file exists there. */
    readonly path: string;
    readonly document: ManagedPolicyDocument | undefined;
    readonly effectiveDocument?: EffectivePolicyDocument;
    readonly settings: ManagedSettings.ManagedSettings;
    readonly providers: ManagedProviders.ManagedProviders;
    /** What clients are told; absent when no policy applies. */
    readonly summary: ManagedPolicySummary | undefined;
  }
>()("t3/policy/ManagedPolicy") {}

type LimitsSummary = NonNullable<ManagedPolicySummary["limits"]>;

const encodeDocumentJson = Schema.encodeEffect(Schema.fromJsonString(ManagedPolicyDocument));

/** What `t3 policy show` compares to tell whether a running server loaded the installed policy. */
export const loadedPolicy = Effect.fn("ManagedPolicy.loadedPolicy")(function* (
  policy: Pick<ManagedPolicy["Service"], "path" | "document">,
) {
  if (policy.document === undefined) return null;
  const json = yield* encodeDocumentJson(policy.document).pipe(Effect.orDie);
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(json),
  );
  return {
    source: policy.path,
    organization: policy.document.organization,
    fingerprint: Hex.encode(digest).slice(0, 12),
  };
});

/**
 * The organization whose policy switches `capability` off, or undefined when it is allowed.
 * Only an explicit `false` restricts.
 */
export function deniedBy(
  policy: Pick<ManagedPolicy["Service"], "document" | "effectiveDocument">,
  capability: "webhookTasks" | "telemetry" | "previewTunnel" | "worktreeLayoutCommands",
): string | undefined {
  if (policy.document?.limits?.[capability] === false) return policy.document.organization;
  return policy.effectiveDocument?.limits?.[capability] === false
    ? policy.effectiveDocument.organization
    : undefined;
}

/** Build the service from a decoded document; fails when the document cannot be enforced. */
export const fromDocument = Effect.fn("ManagedPolicy.fromDocument")(function* (
  path: string,
  document: ManagedPolicyDocument | undefined,
) {
  if (document === undefined) {
    return ManagedPolicy.of({
      path,
      document: undefined,
      settings: ManagedSettings.unmanagedSettings,
      providers: ManagedProviders.unmanagedProviders,
      summary: undefined,
    });
  }
  const maxRuntimeMode = document.limits?.maxRuntimeMode;
  const settings = ManagedSettings.makeManagedSettings(document.settings ?? {}, maxRuntimeMode);
  if (settings._tag === "Invalid") {
    return yield* new ManagedPolicyFileError({ path, reason: settings.reason });
  }
  // A ceiling alone also shapes providers: their launch configuration becomes the administrator's.
  const providerLimits = document.limits?.providers;
  const providers =
    providerLimits === undefined && maxRuntimeMode === undefined
      ? undefined
      : ManagedProviders.makeManagedProviders(
          providerLimits ?? {},
          maxRuntimeMode,
          yield* HostProcess.Platform,
        );
  if (providers?._tag === "Invalid") {
    return yield* new ManagedPolicyFileError({ path, reason: providers.reason });
  }
  const lockedInstanceFields = providers?.providers.lockedInstanceFields ?? {};
  return ManagedPolicy.of({
    path,
    document,
    settings: settings.settings,
    providers: providers?.providers ?? ManagedProviders.unmanagedProviders,
    summary: {
      organization: document.organization,
      ...(document.supportUrl === undefined ? {} : { supportUrl: document.supportUrl }),
      lockedSettings: settings.settings.lockedPaths,
      ...(document.limits === undefined
        ? {}
        : { limits: summarizeLimits(document, lockedInstanceFields) }),
    },
  });
});

const limitsAllowConnect = (document: ManagedPolicyDocument | EffectivePolicyDocument) =>
  document.limits?.connect !== false &&
  (document.limits?.clients === undefined || document.limits.clients.includes("remote"));

// Copies only what clients may see; other limits can carry values that stay on the server.
function summarizeLimits(
  document: ManagedPolicyDocument | EffectivePolicyDocument,
  lockedInstanceFields: Readonly<Record<string, ReadonlyArray<string>>>,
): LimitsSummary {
  const {
    maxRuntimeMode,
    clients,
    webhookTasks,
    telemetry,
    browserCookieImport,
    previewTunnel,
    worktreeLayoutCommands,
    providers,
    updates,
  } = document.limits ?? {};
  const connect = limitsAllowConnect(document);
  return {
    ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
    ...(clients?.[0] === undefined ? {} : { clients: [clients[0], ...clients.slice(1)] }),
    ...(connect ? {} : { connect: false }),
    ...(webhookTasks === undefined ? {} : { webhookTasks }),
    ...(telemetry === undefined ? {} : { telemetry }),
    ...(browserCookieImport === undefined ? {} : { browserCookieImport }),
    ...(previewTunnel === undefined ? {} : { previewTunnel }),
    ...(worktreeLayoutCommands === undefined ? {} : { worktreeLayoutCommands }),
    ...(providers?.allowedDrivers === undefined && Object.keys(lockedInstanceFields).length === 0
      ? {}
      : {
          providers: {
            ...(providers?.allowedDrivers === undefined
              ? {}
              : { allowedDrivers: providers.allowedDrivers }),
            ...(Object.keys(lockedInstanceFields).length === 0 ? {} : { lockedInstanceFields }),
          },
        }),
    ...(updates === undefined
      ? {}
      : {
          updates: {
            mode: updates.mode,
            ...(updates.allowNightly === undefined ? {} : { allowNightly: updates.allowNightly }),
          },
        }),
  };
}

/** Read and validate the policy at `path`; a missing file means no policy. */
export const load = Effect.fn("ManagedPolicy.load")(function* (path: string) {
  return yield* fromDocument(path, yield* readManagedPolicyFile(path));
});

export function restrictToB3(policy: ManagedPolicy["Service"]): ManagedPolicy["Service"] {
  const limits = policy.document?.limits;
  const effectiveDocument: EffectivePolicyDocument = {
    ...policy.document,
    schemaVersion: 1,
    organization: policy.document?.organization ?? "B3 Code",
    limits: {
      ...limits,
      clients: (limits?.clients ?? ["desktop", "local-browser"]).filter(
        (client) => client !== "remote",
      ),
      connect: false,
      webhookTasks: false,
      telemetry: false,
      previewTunnel: false,
      browserCookieImport: false,
      updates: { ...limits?.updates, mode: "off" },
    },
  };
  return {
    ...policy,
    effectiveDocument,
    summary: {
      organization: effectiveDocument.organization,
      lockedSettings: policy.settings.lockedPaths,
      ...policy.summary,
      limits: summarizeLimits(effectiveDocument, policy.providers.lockedInstanceFields),
    },
  };
}

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const found = yield* readManagedPolicy(platform, [
    ...ManagedProviders.knownDriverLabels().map(({ driver }) => driver),
    "grok",
  ]);
  const policy = yield* fromDocument(found?.source ?? managedPolicyPath(platform), found?.document);
  const path = policy.path;
  if (policy.summary !== undefined) {
    yield* Effect.logInfo("Managed policy applies.", {
      path,
      organization: policy.summary.organization,
      lockedSettings: policy.summary.lockedSettings,
    });
  }
  return restrictToB3(policy);
});

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

export const layer = Layer.effect(ManagedPolicy, make).pipe(
  Layer.provide(
    layerWindowsRegistry(async () => requireForFfi("ffi-rs") as typeof import("ffi-rs")),
  ),
);

/** A policy for tests; `undefined` means unmanaged. */
export const layerTest = (document?: ManagedPolicyDocument) =>
  Layer.effect(ManagedPolicy, fromDocument("/test/policy.json", document));
