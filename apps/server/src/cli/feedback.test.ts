import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as TestConsole from "effect/testing/TestConsole";
import { CliError, Command } from "effect/cli";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { FEEDBACK_OFF_MESSAGE } from "../feedback/FeedbackReport.ts";
import { makeCli } from "../binCli.ts";
import { feedbackCommand } from "./feedback.ts";

const layerCli = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
);

it.effect("rejects the legacy feedback command before opening B3 state", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "b3-feedback-cli-" });
    const run = Command.runWith(makeCli(), { version: "0.0.0", renderErrors: false });
    const error = yield* run(["feedback", "list", "--base-dir", baseDir]).pipe(Effect.flip);
    expect(CliError.isCliError(error) && error._tag === "ShowHelp").toBe(true);
    expect(yield* fs.exists(path.join(baseDir, "userdata"))).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(layerCli)),
);

/** Runs a failing command: stderr gets exactly one line, and the runtime logs nothing more. */
const expectOneLine = (args: ReadonlyArray<string>, baseDir: string, stderr: string) =>
  Effect.gen(function* () {
    const before = (yield* TestConsole.errorLines).length;
    const error = yield* Command.runWith(feedbackCommand, { version: "0.0.0" })([
      ...args,
      "--base-dir",
      baseDir,
    ]).pipe(Effect.flip);
    const lines = (yield* TestConsole.errorLines).slice(before);
    expect(lines, args.join(" ")).toHaveLength(1);
    expect(String(lines[0]), args.join(" ")).toContain(stderr);
    if (stderr === FEEDBACK_OFF_MESSAGE) expect(lines).toEqual([FEEDBACK_OFF_MESSAGE]);
    expect((error as { readonly [Runtime.errorReported]?: boolean })[Runtime.errorReported]).toBe(
      false,
    );
  });

it.effect("reads legacy reports from local settings and SQLite", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feedback-cli-" });
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    yield* expectOneLine(["list"], baseDir, FEEDBACK_OFF_MESSAGE);
    const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
    expect(yield* fs.exists(dbPath)).toBe(false);
    const turnOn = (dir: string) =>
      fs.writeFileString(
        path.join(dir, "userdata", "settings.json"),
        JSON.stringify({ agentFeedback: { mode: "auto" } }),
      );
    const listJson = (dir: string) =>
      Command.runWith(feedbackCommand, { version: "0.0.0" })([
        "list",
        "--json",
        "--base-dir",
        dir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => JSON.parse(String(lines.at(-1)))),
      );

    // A file the server rejects reads as the defaults, so Off, as the server would read it.
    const rejected = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feedback-cli-" });
    yield* fs.makeDirectory(path.join(rejected, "userdata"), { recursive: true });
    yield* fs.writeFileString(
      path.join(rejected, "userdata", "settings.json"),
      '{"agentFeedback":{"mode":"auto"},"providers":1}',
    );
    yield* expectOneLine(["list"], rejected, FEEDBACK_OFF_MESSAGE);

    // On, a damaged database is one line too.
    const damaged = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feedback-cli-" });
    yield* fs.makeDirectory(path.join(damaged, "userdata"), { recursive: true });
    yield* turnOn(damaged);
    yield* fs.writeFileString(path.join(damaged, "userdata", "statev2.sqlite"), "not a database");
    yield* expectOneLine(["list"], damaged, "Could not read this machine's feedback reports: ");

    // A database from before agent feedback, with no table for it, lists nothing.
    const older = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feedback-cli-" });
    yield* fs.makeDirectory(path.join(older, "userdata"), { recursive: true });
    yield* turnOn(older);
    const olderDatabase = new NodeSqlite.DatabaseSync(
      path.join(older, "userdata", "statev2.sqlite"),
    );
    olderDatabase.exec("CREATE TABLE projection_projects (project_id TEXT)");
    olderDatabase.close();
    expect(yield* listJson(older)).toEqual([]);

    // On, the list prints each stored report whole, trace included, with no server running.
    yield* turnOn(baseDir);
    yield* Effect.scoped(Layer.build(SqlitePersistence.layerFromPath(dbPath)));
    const trace = {
      turns: 1,
      textTurns: 0,
      truncated: false,
      entries: [{ turn: 1, type: "user", length: 4 }],
    };
    const database = new NodeSqlite.DatabaseSync(dbPath);
    database
      .prepare(
        `INSERT INTO agent_feedback (id, thread_id, run_id, created_at, kind, subject, expected,
          actual, workaround, user_requested, trace, source, sent)
        VALUES ('r1', 't1', 'run1', '2026-11-17T00:00:00.000Z', 'bug', 't3_thread_read', 'a', 'b',
          '', 1, ?, 'mcp', 1)`,
      )
      .run(JSON.stringify(trace));
    database.close();
    expect(yield* listJson(baseDir)).toEqual([
      {
        id: "r1",
        threadId: "t1",
        createdAt: "2026-11-17T00:00:00.000Z",
        kind: "bug",
        subject: "t3_thread_read",
        expected: "a",
        actual: "b",
        workaround: "",
        userRequested: true,
        trace,
        source: "mcp",
        sent: true,
      },
    ]);

    const before = (yield* TestConsole.logLines).length;
    const list = Command.runWith(feedbackCommand, { version: "0.0.0" });
    const traceDb = new NodeSqlite.DatabaseSync(dbPath);
    const setTrace = traceDb.prepare("UPDATE agent_feedback SET trace = ? WHERE id = 'r1'");
    for (const next of [trace, { ...trace, turns: 2 }]) {
      setTrace.run(JSON.stringify(next));
      yield* list(["list", "--base-dir", baseDir]);
    }
    traceDb.close();
    const lines = (yield* TestConsole.logLines).slice(before).map(String);
    expect(lines.filter((line) => line.startsWith("  trace: "))).toEqual([
      "  trace: outline of 1 turn (1 entry), text of 0",
      "  trace: outline of 2 turns (1 entry), text of 0",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerCli)),
);
