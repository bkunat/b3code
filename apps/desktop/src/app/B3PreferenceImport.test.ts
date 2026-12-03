// @effect-diagnostics nodeBuiltinImport:off -- The importer is exercised against disposable filesystem entries.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ClientSettingsSchema, ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { importB3Preferences } from "./B3PreferenceImport.ts";

async function fixture(root: string) {
  const officialStateDir = NodePath.join(root, "official", "userdata");
  const b3StateDir = NodePath.join(root, "b3", "userdata");
  await NodeFSP.mkdir(officialStateDir, { recursive: true });
  return { officialStateDir, b3StateDir, homeDirectory: root };
}

async function relocateUserdata(officialStateDir: string, relocated: string) {
  await NodeFSP.rename(officialStateDir, relocated);
  await NodeFSP.symlink(
    NodePath.relative(NodePath.dirname(officialStateDir), relocated),
    officialStateDir,
  );
}

function put(dir: string, name: string, data: unknown) {
  return NodeFSP.writeFile(NodePath.join(dir, name), JSON.stringify(data));
}

async function read(dir: string, name: string): Promise<unknown> {
  return JSON.parse(await NodeFSP.readFile(NodePath.join(dir, name), "utf8"));
}

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

describe("importB3Preferences", () => {
  it.each(["regular files", "dotfile links", "relocated userdata"])(
    "copies portable preferences once from %s",
    async (kind) => {
      await using temp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "b3-prefs-"),
      );
      const paths = await fixture(temp.path);
      const { officialStateDir, b3StateDir } = paths;
      const relocated = NodePath.join(temp.path, "relocated-state");
      if (kind === "relocated userdata") await relocateUserdata(officialStateDir, relocated);
      const theme = { name: "Nightfall", appearance: "dark", canvas: "#222222", accent: "#ababab" };
      const bounds = { x: 12, y: 20, width: 1200, height: 800 };
      const themeDir = NodePath.join(officialStateDir, "themes");
      const dotfiles = NodePath.join(temp.path, "dotfiles", "t3");
      const preferenceDir = kind === "dotfile links" ? dotfiles : officialStateDir;
      const settingsName = kind === "dotfile links" ? "settings.jsonc" : "settings.json";
      const preferences = [
        ["settings.json", settingsName],
        ["desktop-settings.json", "desktop-settings.json"],
        ["client-settings.json", "client-settings.json"],
        ["keybindings.json", "keybindings.json"],
      ] as const;
      if (kind === "dotfile links") {
        await NodeFSP.mkdir(dotfiles, { recursive: true });
        for (const [name, target] of preferences) {
          await NodeFSP.symlink(
            NodePath.relative(officialStateDir, NodePath.join(dotfiles, target)),
            NodePath.join(officialStateDir, name),
          );
        }
      }
      await NodeFSP.mkdir(themeDir);
      await Promise.all([
        put(themeDir, "nightfall.json", theme),
        put(themeDir, "another.json", theme),
        NodeFSP.writeFile(
          NodePath.join(preferenceDir, settingsName),
          '{\n // Local UI choice\n "branchNamePrefix": "mine", "defaultTheme": "nightfall",\n "defaultThemeSetAt": "2026-10-01", "defaultAppearance": "dark",\n "automaticGitFetchInterval": 60000, "snoozeLimitedThreads": true, "ghqCloneLayout": "invalid",\n }',
        ),
        put(preferenceDir, "desktop-settings.json", {
          mainWindowBounds: bounds,
          mainWindowMaximized: true,
          localEnvironmentEnabled: false,
          tailscaleServeEnabled: true,
          serverExposureMode: "local-network",
          updateChannel: "nightly",
          wslOnly: true,
        }),
        put(preferenceDir, "client-settings.json", {
          settings: {
            language: "pl",
            sendShortcut: "mod-enter",
            chatWidth: "unrecognized",
            loadBalancingEnabled: true,
            loadBalancingWeights: { official: 40 },
            browserProfiles: [{ id: "official", name: "Official profile", kind: "persistent" }],
            browserDefaultProfileId: "official",
            sidebarProjectGroupingOverrides: { "official:project": "repository" },
            pullRequestMergeMethodOverrides: { "official:project": "squash" },
          },
        }),
        put(preferenceDir, "keybindings.json", [
          { key: "mod+shift+n", command: "chat.new" },
          { key: "ctrl+alt+d", command: "diff.toggle", when: "!terminalFocus" },
          { key: "ctrl+t", command: "unknown" },
          { key: "ctrl+x", command: "composer.host" },
          { key: "ctrl+y", command: "script.test.run" },
          { key: "ctrl", command: "chat.new" },
        ]),
        put(officialStateDir, "saved-environments.json", { sourceSessions: ["fixture"] }),
      ]);
      const officialSettings = await NodeFSP.readFile(
        NodePath.join(officialStateDir, "settings.json"),
      );
      const sourceEntries = (await NodeFSP.readdir(officialStateDir)).sort();

      await Promise.all([importB3Preferences(paths), importB3Preferences(paths)]);

      const settings = await read(b3StateDir, "settings.json");
      expect(settings).toEqual({
        branchNamePrefix: "mine",
        defaultTheme: "nightfall",
        defaultThemeSetAt: "2026-10-01",
        defaultAppearance: "dark",
        automaticGitFetchInterval: 60000,
        snoozeLimitedThreads: true,
      });
      expect(decodeServerSettings(settings).defaultTheme).toBe("nightfall");
      expect(await read(NodePath.join(b3StateDir, "themes"), "nightfall.json")).toEqual(theme);
      expect(await NodeFSP.readdir(NodePath.join(b3StateDir, "themes"))).toEqual([
        "nightfall.json",
      ]);
      expect(await read(b3StateDir, "desktop-settings.json")).toEqual({
        mainWindowBounds: bounds,
        mainWindowMaximized: true,
      });
      const clientSettings = await read(b3StateDir, "client-settings.json");
      expect(clientSettings).toEqual({ language: "pl", sendShortcut: "mod-enter" });
      expect(decodeClientSettings(clientSettings).language).toBe("pl");
      expect(await read(b3StateDir, "keybindings.json")).toEqual([
        { key: "mod+shift+n", command: "chat.new" },
        { key: "ctrl+alt+d", command: "diff.toggle", when: "!terminalFocus" },
      ]);
      expect((await NodeFSP.readdir(b3StateDir)).sort()).toEqual([
        ".b3-preferences-imported-v1",
        "client-settings.json",
        "desktop-settings.json",
        "keybindings.json",
        "settings.json",
        "themes",
      ]);
      expect(await NodeFSP.readFile(NodePath.join(officialStateDir, "settings.json"))).toEqual(
        officialSettings,
      );
      expect((await NodeFSP.readdir(officialStateDir)).sort()).toEqual(sourceEntries);
      if (kind === "relocated userdata") {
        expect(await NodeFSP.readlink(officialStateDir)).toBe("../relocated-state");
      }
      for (const [name] of preferences) {
        expect((await NodeFSP.lstat(NodePath.join(b3StateDir, name))).isFile()).toBe(true);
      }

      await put(preferenceDir, settingsName, { branchNamePrefix: "official edit" });
      expect(await read(b3StateDir, "settings.json")).toEqual(settings);
      await put(b3StateDir, "settings.json", { branchNamePrefix: "b3 edit" });
      expect(await read(officialStateDir, "settings.json")).toEqual({
        branchNamePrefix: "official edit",
      });
      await NodeFSP.rm(NodePath.join(b3StateDir, "keybindings.json"));
      await importB3Preferences(paths);
      expect(await read(b3StateDir, "settings.json")).toEqual({ branchNamePrefix: "b3 edit" });
      await expect(read(b3StateDir, "keybindings.json")).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("preserves supported provider and account preferences and removes environment-specific settings", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    const { officialStateDir, b3StateDir } = paths;
    const officialHome = NodePath.dirname(officialStateDir);
    const aliasedOfficialHome = NodePath.join(temp.path, "aliased-official");
    await NodeFSP.symlink(officialHome, aliasedOfficialHome);
    await put(officialStateDir, "settings.json", {
      providerInstances: {
        codex: { driver: "codex", enabled: true },
        claudeTeam: {
          driver: "claudeAgent",
          displayName: "Team",
          usageAccess: "allowed",
          environment: [{ name: "ANTHROPIC_API_KEY", value: "fixture", sensitive: true }],
          config: {
            binaryPath: "claude",
            homePath: "~/claude-custom",
            launchArgs: "--extra fixture",
            customModels: ["sonnet"],
            apiKey: "fixture",
          },
        },
        codexPersonal: {
          driver: "codex",
          config: {
            homePath: NodePath.join(officialStateDir, "provider-homes", "codex"),
            shadowHomePath: NodePath.join(aliasedOfficialHome, "shadow"),
            customModels: ["gpt-custom"],
          },
        },
        gemini: { driver: "antigravity", config: { apiKey: "fixture" } },
      },
      providers: {
        codex: { homePath: "~/codex-custom" },
        claudeAgent: { enabled: false },
      },
      defaultModelSelection: { provider: "claudeTeam", model: "sonnet" },
      fallbackModelSelection: { instanceId: "gemini", model: "gemini" },
      favorites: [
        { provider: "gemini", model: "gemini" },
        { provider: "codex", model: "gpt" },
      ],
      worktreesDirectory: NodePath.join(temp.path, "external-worktrees"),
      previousWorktreesDirectories: ["/old/worktrees"],
      addProjectBaseDirectory: "~/Code",
      guestSharingEnabled: true,
      linkedEnvironmentsEnabled: true,
      enablePreviewTunnel: true,
      enableAgentBrowserAccess: true,
      observability: { otlpTracesUrl: "https://fixture.invalid" },
      simlockDeviceHostsEnabled: true,
      projectSettingsOverrides: { "project-1": { defaultAutoPull: true } },
      secretProviders: { "fixture-secret-provider": {} },
      mcpServers: { "fixture-mcp": {} },
      textGenerators: { custom: { apiKey: "fixture" } },
    });
    await put(officialStateDir, "client-settings.json", {
      favorites: [
        { provider: "claudeTeam", model: "sonnet" },
        { provider: "gemini", model: "gemini" },
      ],
      providerModelPreferences: {
        gemini: { hiddenModels: ["other"] },
        codexPersonal: { hiddenModels: ["gpt"] },
      },
    });

    await importB3Preferences(paths);

    expect(await read(b3StateDir, "settings.json")).toEqual({
      providerInstances: {
        codex: { driver: "codex", enabled: true, config: { homePath: "~/codex-custom" } },
        claudeAgent: { driver: "claudeAgent", enabled: false },
        claudeTeam: {
          driver: "claudeAgent",
          displayName: "Team",
          usageAccess: "allowed",
          config: { binaryPath: "claude", homePath: "~/claude-custom", customModels: ["sonnet"] },
        },
        codexPersonal: { driver: "codex", config: { customModels: ["gpt-custom"] } },
      },
      defaultModelSelection: { instanceId: "claudeTeam", model: "sonnet" },
      favorites: [{ provider: "codex", model: "gpt" }],
      addProjectBaseDirectory: "~/Code",
    });
    expect(await read(b3StateDir, "client-settings.json")).toEqual({
      favorites: [{ provider: "claudeTeam", model: "sonnet" }],
      providerModelPreferences: { codexPersonal: { hiddenModels: ["gpt"], modelOrder: [] } },
    });
  });

  it("keeps existing B3 files and skips malformed inputs, secrets, and unavailable themes", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    const { officialStateDir, b3StateDir } = paths;
    const theme = { name: "Nightfall", appearance: "dark", canvas: "#222222", accent: "#ababab" };
    const alternateThemes = NodePath.join(temp.path, "themes");
    const alternateDesktop = NodePath.join(temp.path, "secrets.bin");
    const existingClient = NodePath.join(temp.path, "local-client.json");
    await NodeFSP.mkdir(alternateThemes);
    await NodeFSP.mkdir(b3StateDir, { recursive: true });
    await put(temp.path, "local-client.json", { language: "en" });
    await put(temp.path, "secrets.bin", { mainWindowMaximized: true });
    await put(alternateThemes, "nightfall.json", theme);
    await NodeFSP.symlink(
      alternateDesktop,
      NodePath.join(officialStateDir, "desktop-settings.json"),
    );
    await NodeFSP.symlink(alternateThemes, NodePath.join(officialStateDir, "themes"));
    await NodeFSP.symlink(existingClient, NodePath.join(b3StateDir, "client-settings.json"));
    await put(officialStateDir, "client-settings.json", { language: "pl" });
    await put(officialStateDir, "settings.json", {
      defaultTheme: "nightfall",
      defaultThemeSetAt: "old",
      defaultAppearance: "dark",
    });
    await NodeFSP.writeFile(NodePath.join(officialStateDir, "keybindings.json"), "{ broken");

    await importB3Preferences(paths);

    expect(await NodeFSP.readlink(NodePath.join(b3StateDir, "client-settings.json"))).toBe(
      existingClient,
    );
    expect(await read(temp.path, "local-client.json")).toEqual({ language: "en" });
    expect(await read(b3StateDir, "settings.json")).toEqual({ defaultAppearance: "dark" });
    expect((await NodeFSP.readdir(b3StateDir)).sort()).toEqual([
      ".b3-preferences-imported-v1",
      "client-settings.json",
      "settings.json",
    ]);
  });

  it("skips preference links into either app store, databases, and directories", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    const officialHome = NodePath.dirname(paths.officialStateDir);
    const b3Home = NodePath.dirname(paths.b3StateDir);
    const officialAlias = NodePath.join(temp.path, "official-alias");
    const b3Alias = NodePath.join(temp.path, "b3-alias");
    const dotfiles = NodePath.join(temp.path, "dotfiles.json");
    await NodeFSP.mkdir(b3Home);
    await NodeFSP.mkdir(dotfiles);
    await Promise.all([
      NodeFSP.symlink(officialHome, officialAlias),
      NodeFSP.symlink(b3Home, b3Alias),
      put(officialHome, "settings.json", { branchNamePrefix: "official store" }),
      put(b3Home, "client-settings.json", { language: "pl" }),
      put(temp.path, "statev2.sqlite", { mainWindowMaximized: true }),
    ]);
    await Promise.all([
      NodeFSP.symlink(
        NodePath.join(officialAlias, "settings.json"),
        NodePath.join(paths.officialStateDir, "settings.json"),
      ),
      NodeFSP.symlink(
        NodePath.join(b3Alias, "client-settings.json"),
        NodePath.join(paths.officialStateDir, "client-settings.json"),
      ),
      NodeFSP.symlink(
        NodePath.join(temp.path, "statev2.sqlite"),
        NodePath.join(paths.officialStateDir, "desktop-settings.json"),
      ),
      NodeFSP.symlink(dotfiles, NodePath.join(paths.officialStateDir, "keybindings.json")),
    ]);

    await importB3Preferences({
      ...paths,
      officialStateDir: NodePath.join(officialAlias, "userdata"),
    });

    expect(await NodeFSP.readdir(paths.b3StateDir)).toEqual([".b3-preferences-imported-v1"]);
  });

  it("excludes preference links and portable paths into relocated official userdata", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    const { officialStateDir, b3StateDir } = paths;
    const relocated = NodePath.join(temp.path, "relocated-state");
    await relocateUserdata(officialStateDir, relocated);
    await put(relocated, "settings.json", {
      branchNamePrefix: "portable",
      addProjectBaseDirectory: NodePath.join(relocated, "projects"),
      providers: { codex: { homePath: NodePath.join(relocated, "codex") } },
    });
    await put(relocated, "internal-client.json", { language: "pl" });
    await NodeFSP.symlink("internal-client.json", NodePath.join(relocated, "client-settings.json"));
    await put(temp.path, "external-desktop.json", { mainWindowMaximized: true });
    await NodeFSP.symlink(
      "../external-desktop.json",
      NodePath.join(relocated, "desktop-settings.json"),
    );

    await importB3Preferences(paths);

    expect(await read(b3StateDir, "settings.json")).toEqual({
      branchNamePrefix: "portable",
      providerInstances: { codex: { driver: "codex" } },
    });
    expect(await read(b3StateDir, "desktop-settings.json")).toEqual({ mainWindowMaximized: true });
    await expect(read(b3StateDir, "client-settings.json")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    { kind: "a dangling link", target: "missing" },
    { kind: "a link to a file", target: "settings.json" },
    { kind: "a link to itself", target: "userdata" },
  ])("skips import when official userdata is $kind", async ({ target }) => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    await put(NodePath.dirname(paths.officialStateDir), "settings.json", {});
    await NodeFSP.rmdir(paths.officialStateDir);
    await NodeFSP.symlink(target, paths.officialStateDir);

    await importB3Preferences(paths);

    expect(await NodeFSP.readlink(paths.officialStateDir)).toBe(target);
    await expect(NodeFSP.lstat(paths.b3StateDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("completes the first launch even when official T3 has no preference directory yet", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const paths = await fixture(temp.path);
    await NodeFSP.rmdir(paths.officialStateDir);

    await importB3Preferences(paths);
    await NodeFSP.mkdir(paths.officialStateDir);
    await put(paths.officialStateDir, "settings.json", { branchNamePrefix: "created later" });
    await importB3Preferences(paths);

    expect(await NodeFSP.readdir(paths.b3StateDir)).toEqual([".b3-preferences-imported-v1"]);
  });

  it("declines to write when the destination aliases the official directory", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "b3-prefs-"));
    const { officialStateDir } = await fixture(temp.path);
    const aliasedHome = NodePath.join(temp.path, "b3-home");
    await NodeFSP.symlink(NodePath.dirname(officialStateDir), aliasedHome);
    await put(officialStateDir, "settings.json", { branchNamePrefix: "official" });
    await importB3Preferences({
      officialStateDir,
      b3StateDir: NodePath.join(aliasedHome, "userdata"),
    });
    expect(await NodeFSP.readdir(officialStateDir)).toEqual(["settings.json"]);
  });

  it.each([
    { relationship: "same directory as", source: ["b3", "userdata"] },
    { relationship: "an ancestor of", source: ["b3", "userdata", "nested"] },
    { relationship: "a descendant of", source: ["b3"] },
  ])(
    "declines to write when the destination resolves to $relationship relocated userdata",
    async ({ source }) => {
      await using temp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "b3-prefs-"),
      );
      const { officialStateDir, b3StateDir } = await fixture(temp.path);
      const b3Home = NodePath.dirname(b3StateDir);
      const relocated = NodePath.join(temp.path, ...source);
      await NodeFSP.mkdir(NodePath.dirname(relocated), { recursive: true });
      await relocateUserdata(officialStateDir, relocated);
      await put(relocated, "settings.json", { branchNamePrefix: "official" });
      const b3Alias = NodePath.join(temp.path, "b3-alias");
      await NodeFSP.symlink(b3Home, b3Alias);
      const sourceEntries = (await NodeFSP.readdir(relocated)).sort();

      await importB3Preferences({
        officialStateDir,
        b3StateDir: NodePath.join(b3Alias, "userdata"),
      });

      expect((await NodeFSP.readdir(relocated)).sort()).toEqual(sourceEntries);
      await expect(
        NodeFSP.lstat(NodePath.join(b3StateDir, ".b3-preferences-imported-v1")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});
