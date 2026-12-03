// @effect-diagnostics nodeBuiltinImport:off -- The import needs no-follow reads and atomic create-if-absent writes.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ClaudeSettings,
  ClientSettingsSchema,
  CodexSettings,
  EnvironmentThemeFile,
  EnvironmentThemeId,
  KeybindingRule,
  MAX_KEYBINDINGS_COUNT,
  ModelSelection,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ServerSettings,
  THEME_CSS_MAX_LENGTH,
  environmentThemeFileHasColors,
} from "@t3tools/contracts";
import { B3_HOME_NAME } from "@t3tools/shared/b3StoragePaths";
import { compileResolvedKeybindingRule } from "@t3tools/shared/keybindings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { UNPUBLISHABLE_THEME_IDS } from "@t3tools/shared/themePalettes";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { DesktopWindowBoundsSchema } from "../settings/DesktopAppSettings.ts";

const importMarker = ".b3-preferences-imported-v1";
const maxPreferenceBytes = 2 * 1024 * 1024;
const maxThemeBytes = 6 * THEME_CSS_MAX_LENGTH + 16 * 1024;
const decodeJson = Schema.decodeUnknownOption(fromLenientJson(Schema.Unknown));
const decodeModelSelection = Schema.decodeUnknownOption(ModelSelection);
const decodeKeybinding = Schema.decodeUnknownOption(KeybindingRule);
const decodeTheme = Schema.decodeUnknownOption(EnvironmentThemeFile);
const isThemeId = Schema.is(EnvironmentThemeId);
const isProviderId = Schema.is(ProviderInstanceId);

const serverFields = ServerSettings.mapFields(
  Struct.pick([
    "favorites",
    "providerModelPreferences",
    "worktreeCleanup",
    "storageCleanup",
    "fastWorktreeCheckout",
    "responseStreamingMode",
    "agentFeedback",
    "enableProviderUpdateChecks",
    "continueThreadsAfterServerUpdate",
    "keepAwakeWhileAgentsWork",
    "speechModelId",
    "speechAcceleration",
    "speechModelUnloadTimeout",
    "speechPostProcessingModelSelection",
    "defaultAutoPull",
    "defaultModelSelection",
    "fallbackModelSelection",
    "defaultRuntimeMode",
    "enableAgentDeviceAccess",
    "enableDeviceSupport",
    "deviceOnboardingCompleted",
    "sidebarAutoSettleAfterDays",
    "compactIdleThreads",
    "idleCompaction",
    "snoozeLimitedThreads",
    "autoResumeLimitedThreads",
    "snoozePresets",
    "hiddenThreadTags",
    "hideTaggedThreads",
    "workflowsEnabled",
    "workflowSkippedRunsKept",
    "promptSuggestionsEnabled",
    "sidebarAutoSettleKeepPullRequests",
    "sidebarAutoSettleOnMerge",
    "backgroundActivity",
    "automaticGitFetchInterval",
    "providerHealthRefreshInterval",
    "backgroundActivityProfile",
    "defaultTheme",
    "defaultThemeSetAt",
    "defaultAppearance",
    "defaultAppearanceSetAt",
    "defaultThreadEnvMode",
    "newWorktreesStartFromOrigin",
    "worktreeSubmodules",
    "addProjectBaseDirectory",
    "ghqCloneLayout",
    "textGenerationModelSelection",
    "threadTitleInstructions",
    "branchNamingMode",
    "branchNamePrefix",
    "branchNameInstructions",
    "removeAgentCreditsOnMerge",
    "sourceControlWritingStyle",
    "sourceControlWriterModelSelection",
    "reviewGuidesEnabled",
    "reviewGuideModelSelection",
    "reviewGuideInstructions",
    "pullRequestMergeMethod",
    "usageHistoryRetentionDays",
    "usagePriceOverrides",
    "usageModelAliases",
    "usageModelFilter",
    "disabledSkills",
  ]),
).fields;

const clientFields = ClientSettingsSchema.mapFields(
  Struct.omit([
    "loadBalancingEnabled",
    "loadBalancingWeights",
    "browserProfiles",
    "browserDefaultProfileId",
    "onboardingCompletedAt",
    "pullRequestMergeMethodOverrides",
    "sidebarProjectGroupingOverrides",
  ]),
).fields;

const desktopFields = {
  mainWindowBounds: Schema.NullOr(DesktopWindowBoundsSchema),
  mainWindowMaximized: Schema.Boolean,
};

const providerFields = ProviderInstanceConfig.mapFields(
  Struct.pick(["driver", "displayName", "accentColor", "enabled", "usageAccess"]),
).fields;

const codexFields = CodexSettings.mapFields(
  Struct.pick(["setupMode", "enabled", "binaryPath", "homePath", "shadowHomePath", "customModels"]),
).fields;

const claudeFields = ClaudeSettings.mapFields(
  Struct.pick([
    "enabled",
    "binaryPath",
    "homePath",
    "customModels",
    "autoCompactWindow",
    "idleCompaction",
  ]),
).fields;

type JsonObject = Record<string, unknown>;
type FieldSchemas = Readonly<Record<string, Schema.Codec<unknown, unknown, never, never>>>;

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function cleanFields(fields: FieldSchemas, source: JsonObject): JsonObject {
  const entries: Array<readonly [string, unknown]> = [];
  for (const [name, schema] of Object.entries(fields)) {
    if (!Object.hasOwn(source, name)) continue;
    // Keep each valid preference even if another field is malformed or from a newer build.
    const decoded = Schema.decodeUnknownOption(schema)(source[name]);
    if (decoded._tag === "None") continue;
    const encoded = Schema.encodeOption(schema)(decoded.value);
    if (encoded._tag === "Some" && encoded.value !== undefined) entries.push([name, encoded.value]);
  }
  return Object.fromEntries(entries);
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && codes.some((code) => code === error.code);
}

async function statEntry(file: string) {
  try {
    return await NodeFSP.lstat(file);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return undefined;
  }
}

// Resolve the closest existing ancestor as well, so a future directory below a symlink
// cannot alias the official installation.
async function realLocation(file: string): Promise<string> {
  const entry = await statEntry(file);
  if (entry !== undefined) return NodeFSP.realpath(file);
  return NodePath.join(await realLocation(NodePath.dirname(file)), NodePath.basename(file));
}

function containsPath(root: string, file: string): boolean {
  const relative = NodePath.relative(
    root.normalize("NFC").toLowerCase(),
    file.normalize("NFC").toLowerCase(),
  );
  return (
    relative === "" ||
    (!NodePath.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`))
  );
}

function installRoot(stateDir: string): string {
  return NodePath.basename(stateDir) === "userdata" ? NodePath.dirname(stateDir) : stateDir;
}

async function readJson(
  file: string,
  limit = maxPreferenceBytes,
  excludedLinkRoots?: ReadonlyArray<string>,
): Promise<unknown> {
  try {
    let entry = await statEntry(file);
    if (entry?.isSymbolicLink() && excludedLinkRoots !== undefined) {
      file = await NodeFSP.realpath(file);
      if (
        !/^\.jsonc?$/i.test(NodePath.extname(file)) ||
        excludedLinkRoots.some((root) => containsPath(root, file))
      ) {
        return undefined;
      }
      entry = await statEntry(file);
    }
    if (!entry?.isFile() || entry.size > limit) return undefined;
    const handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    try {
      if (!(await handle.stat()).isFile()) return undefined;
      const bytes = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > limit) return undefined;
      const parsed = decodeJson(bytes.toString("utf8", 0, length));
      return parsed._tag === "Some" ? parsed.value : undefined;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (
      !hasCode(error, "ENOENT", "ELOOP", "EISDIR", "ENOTDIR", "ENAMETOOLONG", "EACCES", "EPERM")
    ) {
      throw error;
    }
    return undefined;
  }
}

async function publishJson(file: string, document: unknown): Promise<void> {
  const staging = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(file), ".b3-import-"));
  const temporary = NodePath.join(staging, "preferences.json");
  try {
    const handle = await NodeFSP.open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Link publishes the full file atomically and cannot overwrite an existing B3 preference.
    try {
      await NodeFSP.link(temporary, file);
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  } finally {
    await NodeFSP.rm(staging, { recursive: true, force: true });
  }
}

type PortablePath = (value: unknown, allowBareName?: boolean) => Promise<boolean>;

function portablePathOutside(
  homeDirectory: string,
  ...officialRoots: ReadonlyArray<string>
): PortablePath {
  return async (value, allowBareName = false) => {
    if (typeof value !== "string" || value.includes("\0")) return false;
    if (value === "" || (allowBareName && /^[\w+-][\w.+-]*$/.test(value))) return true;
    const expanded =
      value === "~" || value.startsWith("~/")
        ? NodePath.join(homeDirectory, value.slice(1))
        : value;
    if (
      !NodePath.isAbsolute(expanded) ||
      officialRoots.some((root) => containsPath(root, expanded))
    ) {
      return false;
    }
    try {
      const location = await realLocation(expanded);
      return !officialRoots.some((root) => containsPath(root, location));
    } catch {
      return false;
    }
  };
}

function isSupportedDriver(driver: unknown): driver is "codex" | "claudeAgent" {
  return driver === "codex" || driver === "claudeAgent";
}

async function importProviders(
  source: JsonObject,
  isPortablePath: PortablePath,
): Promise<JsonObject> {
  const legacy = asObject(source.providers) ?? {};
  const instances = asObject(source.providerInstances) ?? {};
  const entries = new Map(Object.entries(instances));
  for (const driver of ["codex", "claudeAgent"] as const) {
    const config = asObject(legacy[driver]);
    if (config !== undefined && !entries.has(driver)) entries.set(driver, { driver, config });
  }

  const providers: Array<readonly [string, JsonObject]> = [];
  for (const [id, entry] of entries) {
    const instance = asObject(entry);
    if (!isProviderId(id) || !instance || !isSupportedDriver(instance.driver)) continue;
    const { driver } = instance;
    const configSource =
      asObject(instance.config) ?? (id === driver ? asObject(legacy[driver]) : undefined);
    const config = cleanFields(driver === "codex" ? codexFields : claudeFields, {
      ...(typeof instance.binaryPath === "string" ? { binaryPath: instance.binaryPath } : {}),
      ...configSource,
    });
    for (const key of ["binaryPath", "homePath", "shadowHomePath"] as const) {
      if (!(await isPortablePath(config[key], key === "binaryPath"))) delete config[key];
    }
    if (config.setupMode === "managed") delete config.shadowHomePath;
    const clean = cleanFields(providerFields, instance);
    if (clean.enabled === undefined && typeof config.enabled === "boolean")
      clean.enabled = config.enabled;
    delete config.enabled;
    if (Object.keys(config).length > 0) clean.config = config;
    providers.push([id, clean]);
  }
  return Object.fromEntries(providers);
}

function supportedProviders(settings: JsonObject): ReadonlySet<string> {
  const ids = new Set(["codex", "claudeAgent"]);
  for (const [id, entry] of Object.entries(asObject(settings.providerInstances) ?? {})) {
    if (isSupportedDriver(asObject(entry)?.driver)) ids.add(id);
    else ids.delete(id);
  }
  return ids;
}

function filterModelPreferences(settings: JsonObject, supported: ReadonlySet<string>): void {
  if (Array.isArray(settings.favorites)) {
    settings.favorites = settings.favorites.filter((entry) => {
      const provider = asObject(entry)?.provider;
      return typeof provider === "string" && supported.has(provider);
    });
  }
  const preferences = asObject(settings.providerModelPreferences);
  if (preferences !== undefined) {
    settings.providerModelPreferences = Object.fromEntries(
      Object.entries(preferences).filter(([id]) => supported.has(id)),
    );
  }
}

async function ensureTheme(
  id: string,
  officialStateDir: string,
  b3StateDir: string,
): Promise<boolean> {
  if (id === "" || UNPUBLISHABLE_THEME_IDS.has(id)) return true;
  if (!isThemeId(id)) return false;

  const destinationDir = NodePath.join(b3StateDir, "themes");
  const destinationEntry = await statEntry(destinationDir);
  if (destinationEntry !== undefined && !destinationEntry.isDirectory()) return false;
  const destination = NodePath.join(destinationDir, `${id}.json`);
  if ((await statEntry(destination)) === undefined) {
    const source = NodePath.join(officialStateDir, "themes");
    if (!(await statEntry(source))?.isDirectory()) return false;
    const theme = decodeTheme(await readJson(NodePath.join(source, `${id}.json`), maxThemeBytes));
    if (theme._tag === "None" || !environmentThemeFileHasColors(theme.value)) return false;
    await NodeFSP.mkdir(destinationDir, { recursive: true, mode: 0o700 });
    if (!(await statEntry(destinationDir))?.isDirectory()) return false;
    await publishJson(destination, theme.value);
  }
  const existing = decodeTheme(await readJson(destination, maxThemeBytes));
  return existing._tag === "Some" && environmentThemeFileHasColors(existing.value);
}

async function cleanServerSettings(
  source: JsonObject,
  officialStateDir: string,
  b3StateDir: string,
  isPortablePath: PortablePath,
): Promise<JsonObject> {
  const settings = cleanFields(serverFields, source);
  const providers = await importProviders(source, isPortablePath);
  if (Object.keys(providers).length > 0) settings.providerInstances = providers;
  const supported = supportedProviders(settings);
  filterModelPreferences(settings, supported);
  for (const key of [
    "defaultModelSelection",
    "fallbackModelSelection",
    "textGenerationModelSelection",
    "speechPostProcessingModelSelection",
    "sourceControlWriterModelSelection",
    "reviewGuideModelSelection",
  ]) {
    if (settings[key] === null) continue;
    const selection = decodeModelSelection(settings[key]);
    if (selection._tag === "Some" && !supported.has(selection.value.instanceId))
      delete settings[key];
  }
  if (!(await isPortablePath(settings.addProjectBaseDirectory)))
    delete settings.addProjectBaseDirectory;
  if (
    typeof settings.defaultTheme !== "string" ||
    !(await ensureTheme(settings.defaultTheme, officialStateDir, b3StateDir))
  ) {
    delete settings.defaultTheme;
    delete settings.defaultThemeSetAt;
  }
  return settings;
}

function cleanKeybindings(source: ReadonlyArray<unknown>): ReadonlyArray<KeybindingRule> {
  return source.slice(0, MAX_KEYBINDINGS_COUNT).flatMap((entry) => {
    const decoded = decodeKeybinding(entry);
    if (decoded._tag === "None") return [];
    const rule = decoded.value;
    return rule.command.startsWith("script.") ||
      rule.command === "composer.host" ||
      rule.command === "composer.cycleHost" ||
      compileResolvedKeybindingRule(rule) === null
      ? []
      : [rule];
  });
}

function nonEmpty(settings: JsonObject): JsonObject | undefined {
  return Object.keys(settings).length > 0 ? settings : undefined;
}

export async function importB3Preferences(input: {
  readonly officialStateDir: string;
  readonly b3StateDir: string;
  readonly homeDirectory?: string;
}): Promise<void> {
  const official = NodePath.resolve(input.officialStateDir);
  const destination = NodePath.resolve(input.b3StateDir);
  const destinationEntry = await statEntry(destination);
  if (destinationEntry !== undefined && !destinationEntry.isDirectory()) return;
  if (
    destinationEntry !== undefined &&
    (await statEntry(NodePath.join(destination, importMarker))) !== undefined
  )
    return;

  const officialEntry = await statEntry(official);
  if (
    officialEntry !== undefined &&
    !officialEntry.isDirectory() &&
    !officialEntry.isSymbolicLink()
  )
    return;
  const officialStateDir =
    officialEntry === undefined
      ? undefined
      : await NodeFSP.realpath(official).catch((error) => {
          if (
            officialEntry.isSymbolicLink() &&
            hasCode(error, "ENOENT", "ELOOP", "ENOTDIR", "ENAMETOOLONG", "EACCES", "EPERM")
          ) {
            return undefined;
          }
          throw error;
        });
  if (
    officialEntry !== undefined &&
    (officialStateDir === undefined || !(await statEntry(officialStateDir))?.isDirectory())
  ) {
    return;
  }
  const [officialRoot, b3StateDir] = await Promise.all([
    realLocation(installRoot(official)),
    realLocation(destination),
  ]);
  const sourceRoots =
    officialStateDir === undefined ? [officialRoot] : [officialRoot, officialStateDir];
  if (
    sourceRoots.some((root) => containsPath(root, b3StateDir) || containsPath(b3StateDir, root))
  ) {
    return;
  }
  const marker = NodePath.join(b3StateDir, importMarker);
  await NodeFSP.mkdir(b3StateDir, { recursive: true, mode: 0o700 });

  if (officialStateDir !== undefined) {
    const homeDirectory = input.homeDirectory ?? NodeOS.homedir();
    const appData = NodePath.join(homeDirectory, "Library", "Application Support");
    const officialRoots = [
      ...sourceRoots,
      installRoot(official),
      NodePath.join(homeDirectory, ".t3"),
      NodePath.join(appData, "t3code-v2"),
    ];
    const isPortablePath = portablePathOutside(homeDirectory, ...officialRoots);
    const preferenceStoreRoots = [
      ...officialRoots,
      installRoot(destination),
      installRoot(b3StateDir),
      NodePath.join(homeDirectory, B3_HOME_NAME),
      NodePath.join(appData, "b3code-v2"),
    ];
    const excludedLinkRoots = await Promise.all(
      preferenceStoreRoots.map((root) => NodeFSP.realpath(root).catch(() => root)),
    );

    const copyPreference = async (
      filename: string,
      transform: (value: unknown) => unknown | Promise<unknown>,
    ): Promise<void> => {
      const target = NodePath.join(b3StateDir, filename);
      if ((await statEntry(target)) !== undefined) return;
      const raw = await readJson(
        NodePath.join(officialStateDir, filename),
        maxPreferenceBytes,
        excludedLinkRoots,
      );
      if (raw === undefined) return;
      const transformed = await transform(raw);
      if (transformed !== undefined) await publishJson(target, transformed);
    };

    await copyPreference("settings.json", async (raw) => {
      const source = asObject(raw);
      if (source !== undefined) {
        return nonEmpty(
          await cleanServerSettings(source, officialStateDir, b3StateDir, isPortablePath),
        );
      }
    });
    await copyPreference("client-settings.json", async (raw) => {
      const doc = asObject(raw);
      const source =
        doc !== undefined && Object.hasOwn(doc, "settings") ? asObject(doc.settings) : doc;
      if (source === undefined) return undefined;
      const settings = cleanFields(clientFields, source);
      const b3Settings = asObject(await readJson(NodePath.join(b3StateDir, "settings.json"))) ?? {};
      filterModelPreferences(settings, supportedProviders(b3Settings));
      return nonEmpty(settings);
    });
    await copyPreference("desktop-settings.json", (raw) => {
      const source = asObject(raw);
      return source === undefined ? undefined : nonEmpty(cleanFields(desktopFields, source));
    });
    await copyPreference("keybindings.json", (raw) =>
      Array.isArray(raw) ? cleanKeybindings(raw) : undefined,
    );
  }

  await publishJson(marker, { version: 1 });
}
