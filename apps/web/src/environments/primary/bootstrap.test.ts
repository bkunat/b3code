import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readPrimaryEnvironmentTarget, resolvePrimaryEnvironmentHttpUrl } from ".";

function installTestBrowser(url: string) {
  vi.stubGlobal("window", {
    location: new URL(url),
    history: {
      replaceState: vi.fn(),
    },
  });
}

describe("environmentBootstrap", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    installTestBrowser("http://localhost/");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["VITE_HTTP_URL", "https://remote.example.com"],
    ["VITE_WS_URL", "WSS://remote.example.com"],
  ])("ignores a legacy %s override", (key, value) => {
    vi.stubEnv(key, value);
    expect(readPrimaryEnvironmentTarget()?.target).toEqual({
      httpBaseUrl: "http://localhost/",
      wsBaseUrl: "ws://localhost/",
    });
  });

  it("rejects a remote page origin", () => {
    installTestBrowser("https://remote.example.com");
    expect(() => readPrimaryEnvironmentTarget()).toThrow("Could not parse");
  });

  it("does not adopt the page origin when Electron has no bundled backend", () => {
    vi.stubGlobal("window", {
      location: new URL("http://localhost:3773"),
      desktopBridge: { getLocalEnvironmentBootstraps: () => [] },
    });
    expect(() => readPrimaryEnvironmentTarget()).toThrow("Desktop bootstrap is missing");
  });

  it("uses the vite proxy for desktop-managed loopback descriptor requests during local dev", () => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "http://127.0.0.1:5733");
    vi.stubGlobal("window", {
      location: new URL("http://127.0.0.1:5733/"),
      history: {
        replaceState: vi.fn(),
      },
      desktopBridge: {
        getLocalEnvironmentEnabled: () => true,
        getLocalEnvironmentBootstraps: () => [
          {
            id: "primary",
            label: "Windows",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
            bootstrapToken: "desktop-bootstrap-token",
          },
        ],
      },
    });

    expect(resolvePrimaryEnvironmentHttpUrl("/.well-known/t3/environment")).toBe(
      "http://127.0.0.1:5733/.well-known/t3/environment",
    );
  });
});
