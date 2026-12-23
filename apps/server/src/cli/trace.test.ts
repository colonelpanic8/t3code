import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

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

it("counts interrupted and failed spans from exit, attributes, and status", () => {
  const summarizer = makeTraceSpanSummary();
  const endTimeUnixNano = "1000000";
  [
    span("work", 1, 1, "Interrupted"),
    span("work", 1, 1, "Failure"),
    JSON.stringify({
      name: "work",
      durationMs: 1,
      endTimeUnixNano,
      attributes: { "effect.fiber.interrupted": true },
    }),
    JSON.stringify({
      name: "work",
      durationMs: 1,
      endTimeUnixNano,
      status: { code: "1", message: "Interrupted" },
    }),
    JSON.stringify({ name: "work", durationMs: 1, endTimeUnixNano, status: { code: "2" } }),
    JSON.stringify({ name: "work", durationMs: 1, endTimeUnixNano: "1500000.5" }),
    JSON.stringify({ name: "work", durationMs: 1, endTimeUnixNano, status: { code: 2 } }),
    JSON.stringify({ name: "work", durationMs: 1, endTimeUnixNano, exit: "Failure" }),
  ].forEach(summarizer.addLine);
  const summary = summarizer.finish();

  assert.strictEqual(summary.skippedLineCount, 2);
  assert.deepStrictEqual(
    summary.spans.map(({ name, count, interrupted, failures }) => ({
      name,
      count,
      interrupted,
      failures,
    })),
    [{ name: "work", count: 6, interrupted: 3, failures: 2 }],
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
