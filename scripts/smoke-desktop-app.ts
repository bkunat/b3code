// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off
// Launches a packaged desktop app against a seeded B3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;
const DESKTOP_PAGE_URL = /^t3code(?:-dev)?:\/\/app(?:\/|$)/;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const b3Home = NodePath.join(home, "b3");
const electronProfile = NodePath.join(home, "chromium");
NodeFS.mkdirSync(electronProfile);
NodeFS.mkdirSync(NodePath.join(b3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(b3Home, "userdata/statev2.sqlite"));

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
  });

async function waitForDesktopPage(context: BrowserContext): Promise<Page> {
  const seenUrls = new Set<string>();
  const recordUrl = (page: Page) => {
    const url = page.url();
    seenUrls.add(
      url.startsWith("data:")
        ? "data: (splash or recovery)"
        : url.split(/[?#]/u, 1)[0] || "about:blank",
    );
  };
  const waitForNavigation = async (page: Page) => {
    recordUrl(page);
    await page.waitForURL(DESKTOP_PAGE_URL, { timeout: STEP_TIMEOUT_MS, waitUntil: "commit" });
    return page;
  };
  const futurePage = context.waitForEvent("page", {
    predicate: (page) =>
      waitForNavigation(page).then(
        () => true,
        () => false,
      ),
    timeout: STEP_TIMEOUT_MS,
  });
  // A page can already exist at attach time or navigate from about:blank after it appears.
  try {
    return await Promise.any([futurePage, ...context.pages().map(waitForNavigation)]);
  } catch (cause) {
    context.pages().forEach(recordUrl);
    throw new Error(
      `The main window did not open. Pages seen: ${[...seenUrls].join(", ") || "none"}.`,
      {
        cause,
      },
    );
  }
}

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
let page: Page | undefined;
try {
  const inheritedEnv = { ...process.env };
  delete inheritedEnv.T3CODE_HOME;
  delete inheritedEnv.ELECTRON_RUN_AS_NODE;
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      `--user-data-dir=${electronProfile}`,
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      "--no-sandbox",
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      env: {
        ...inheritedEnv,
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
        B3CODE_HOME: b3Home,
        B3CODE_ELECTRON_USER_DATA: electronProfile,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: "true",
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  step = "waiting for the main window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  page = await waitForDesktopPage(context);
  step = `finding "${THREAD_TITLE}" in the sidebar`;
  const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
  step = "opening the thread";
  await thread.click({ timeout: STEP_TIMEOUT_MS });
  await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  console.error(error instanceof Error ? error.message : error);
  const screenshotPage =
    page && !page.isClosed()
      ? page
      : browser
          ?.contexts()[0]
          ?.pages()
          .findLast((candidate) => !candidate.isClosed());
  await screenshotPage
    ?.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
    .catch(() => {});
  const logs = NodePath.join(b3Home, "userdata/logs");
  if (NodeFS.existsSync(logs)) {
    NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    const serverLog = NodePath.join(logs, "server-child.log");
    if (NodeFS.existsSync(serverLog)) {
      console.error("\nLast backend output (server-child.log):");
      console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
