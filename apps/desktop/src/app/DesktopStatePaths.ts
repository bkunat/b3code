import * as Option from "effect/Option";
import { B3_HOME_NAME, resolveHomeRelativePath } from "@t3tools/shared/b3StoragePaths";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(b3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(b3Home)) {
    return Option.none();
  }
  const trimmed = b3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly b3Home: Option.Option<string>;
}): string {
  return Option.match(normalizeConfiguredBaseDir(input.b3Home), {
    onNone: () => input.joinPath(input.homeDirectory, B3_HOME_NAME),
    onSome: (value) => resolveHomeRelativePath(value, input.homeDirectory),
  });
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly b3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.b3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
