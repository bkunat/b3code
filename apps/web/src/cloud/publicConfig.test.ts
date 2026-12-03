import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  hasCloudPublicConfig,
  relayTelemetryEnabled,
  resolveCloudPublicConfig,
  resolveRelayTracingConfig,
  setServerRelayTelemetry,
} from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps cloud services and tracing unavailable despite legacy build and desktop settings", () => {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_URL", "https://telemetry.example.test/v1/traces");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_DATASET", "legacy");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_TOKEN", "fixture-token");
  vi.stubGlobal("window", { desktopBridge: { getRelayTelemetryEnabled: () => true } });
  setServerRelayTelemetry(true);

  expect(hasCloudPublicConfig()).toBe(false);
  expect(resolveCloudPublicConfig().relayUrl).toBeNull();
  expect(resolveCloudPublicConfig().clerkPublishableKey).toBeNull();
  expect(relayTelemetryEnabled()).toBe(false);
  expect(resolveRelayTracingConfig()).toBeNull();
});
