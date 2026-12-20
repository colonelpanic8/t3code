import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { makeTraceSpanSummary, traceCommand } from "./trace.ts";

function span(name: string, durationMs: number, endMs: number, exitTag = "Success") {
  return JSON.stringify({
    type: "effect-span",
    name,
    traceId: "trace",
    spanId: "span",
    durationMs,
    endTimeUnixNano: String(BigInt(endMs) * 1_000_000n),
    exit: { _tag: exitTag, cause: "cause" },
  });
}

it("drops spans that ended outside the window and counts unreadable lines", () => {
  const nowMs = Date.UTC(2026, 10, 24);
  const cutoff = BigInt(nowMs) * 1_000_000n - 1n;
  const nextMs = BigInt(nowMs + 1) * 1_000_000n;
  const summarizer = makeTraceSpanSummary({ nowMs, duration: Duration.nanos(1n) });
  [
    span("old", 1, 0),
    JSON.stringify({
      name: "just-before",
      durationMs: 1,
      endTimeUnixNano: String(cutoff - 1n),
    }),
    "",
    "{not json",
    JSON.stringify({ name: "no-duration" }),
    JSON.stringify({ name: "far-future", durationMs: 1, endTimeUnixNano: "9".repeat(22) }),
    JSON.stringify({ name: "blank-end", durationMs: 1, endTimeUnixNano: "" }),
    JSON.stringify({ name: "space-end", durationMs: 1, endTimeUnixNano: "   " }),
    JSON.stringify({ name: "at-cutoff", durationMs: 4, endTimeUnixNano: String(cutoff) }),
    JSON.stringify({ name: "now", durationMs: 2, endTimeUnixNano: String(nextMs - 1n) }),
    JSON.stringify({ name: "next-ms", durationMs: 1, endTimeUnixNano: String(nextMs) }),
  ].forEach(summarizer.addLine);
  const summary = summarizer.finish();

  assert.strictEqual(summary.skippedLineCount, 5);
  assert.deepStrictEqual(
    summary.spans.map((entry) => [entry.name, entry.count]),
    [
      ["at-cutoff", 1],
      ["now", 1],
    ],
  );
});

it.effect("summary reads the trace file and its rotation count from server.json", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({
      prefix: "t3-trace-summary-",
    });
    const traceDir = path.join(baseDir, "userdata", "traces");
    yield* fs.makeDirectory(traceDir, {
      recursive: true,
    });
    yield* fs.writeFileString(
      path.join(baseDir, "userdata", "server.json"),
      JSON.stringify({
        traceFile: "traces/server.ndjson",
        traceMaxFiles: 1,
      }),
    );
    const tracePath = path.join(traceDir, "server.ndjson");
    yield* fs.writeFileString(tracePath, span("current", 1, 0));
    yield* fs.writeFileString(`${tracePath}.1`, span("rotated", 1, 0));
    yield* fs.writeFileString(`${tracePath}.2`, span("beyond-max-files", 1, 0));
    yield* Command.runWith(traceCommand, {
      version: "0.0.0",
    })(["summary", "--base-dir", baseDir]).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {},
          }),
        ),
      ),
    );
    const summary = (yield* TestConsole.logLines).join("\n");
    assert.match(summary, /^2 spans ended/);
    assert.include(summary, "current");
    assert.include(summary, "rotated");
    assert.notInclude(summary, "beyond-max-files");
  }).pipe(Effect.provide(NodeServices.layer)),
);
