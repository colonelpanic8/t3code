import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";
import { serveMember } from "../cluster/Clusters.testkit.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";

const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

const runCli = (args: ReadonlyArray<string>) => runCliWith(args, { version: "0.0.0" });

const printed = TestConsole.logLines.pipe(
  Effect.map((lines) => lines.filter((line): line is string => typeof line === "string")),
);

it.effect("a machine joins a cluster from the command line and can be told to provide only", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cluster-cli-" });
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.join(baseDir, "userdata"));
      yield* persistServerRuntimeState({
        path: path.join(baseDir, "userdata", "server-runtime.json"),
        state: yield* makePersistedServerRuntimeState({
          config: { host: undefined, devUrl: undefined, environmentIdOverride: "fleet:bravo" },
          port: 0,
        }),
      });
      const alpha = yield* serveMember(descriptorOf("environment-alpha", "Alpha"));
      const { cluster } = yield* alpha.clusters.create({ name: "personal" });
      const invite = (uses: number | null) =>
        alpha.clusters
          .invite({
            cluster,
            kind: "server",
            serve: true,
            reach: true,
            admit: false,
            access: "full-access",
            uses,
          })
          .pipe(Effect.map((invited) => invited.token));
      const cli = (...args: ReadonlyArray<string>) =>
        runCli(["cluster", ...args, "--base-dir", baseDir]).pipe(
          Effect.provideService(PeerLinks.LoopbackHost, (host) => host === "localhost"),
        );

      const token = yield* invite(1);
      yield* cli("join", token);
      const joined = (yield* printed).at(-1) ?? "";
      expect(joined).toContain("Joined personal as server, with 1 other member(s).");
      expect(joined).toContain("Linked 1 member(s) of personal.");
      // An invitation is a secret, and is never printed back.
      expect(joined).not.toContain(token);
      expect(
        (yield* alpha.clusters.get(cluster)).members.map((member) => member.environmentId),
      ).toContain("fleet:bravo");
      expect(yield* alpha.linkSessions).toHaveLength(1);

      yield* cli("list");
      const listed = (yield* printed).at(-1) ?? "";
      expect(listed).toContain("this environment: server");
      expect(listed).toContain("Alpha: server, may admit");

      // It may not admit, so it cannot invite.
      expect(yield* cli("invite", "personal").pipe(Effect.flip)).toMatchObject({
        userMessage: "This environment may not admit members to that cluster.",
      });

      yield* cli("leave", "personal");
      yield* alpha.access.enforce;
      expect(yield* alpha.linkSessions).toEqual([]);
      yield* cli("list");
      expect((yield* printed).at(-1)).toContain("This environment is in no trust cluster.");

      yield* cli("join", yield* invite(1), "--provide-only", "--offer", "read-only");
      expect((yield* printed).at(-1)).toContain("Joined personal as server, provides only");
      expect(yield* alpha.linkSessions).toEqual([]);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(layerCliRuntime, TestConsole.layer))),
);
