import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { FEEDBACK_OFF_MESSAGE } from "../feedback/FeedbackReport.ts";
import { feedbackCommand } from "./feedback.ts";

it.effect("reads layered feedback settings before opening a database", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feedback-layers-" });
    const shared = path.join(baseDir, "shared.json");
    yield* fs.writeFileString(shared, '{"agentFeedback":{"mode":"auto"}}');
    const managed = path.join(baseDir, "managed.json");
    yield* fs.writeFileString(managed, '{"agentFeedback":{"mode":"auto"}}');
    const env = { T3CODE_PORT: "3773", T3CODE_SERVER_SHARED_SETTINGS_FILE: shared };
    const run = (env: Record<string, string>) =>
      Command.runWith(feedbackCommand, { version: "0.0.0" })([
        "list",
        "--json",
        "--base-dir",
        baseDir,
      ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

    yield* run(env);
    const sharedOutput = yield* TestConsole.logLines;
    expect(sharedOutput.at(-1)).toBe("[]");
    const stateDir = path.join(baseDir, "userdata");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const settings = path.join(stateDir, "settings.json");
    const local = '{"agentFeedback":{"mode":"off"}}';
    yield* fs.writeFileString(settings, local);
    yield* run(env).pipe(Effect.flip);
    expect(yield* TestConsole.errorLines).toEqual([FEEDBACK_OFF_MESSAGE]);
    yield* run({ ...env, T3CODE_MANAGED_SETTINGS_FILE: managed });
    const managedOutput = yield* TestConsole.logLines;
    expect(managedOutput.at(-1)).toBe("[]");
    expect(yield* fs.readFileString(settings)).toBe(local);
    expect(yield* fs.exists(path.join(stateDir, "statev2.sqlite"))).toBe(false);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer)),
  ),
);
