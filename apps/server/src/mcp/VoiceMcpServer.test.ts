import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import {
  AuthSessionId,
  EnvironmentId,
  RpcClientId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { CodexRealtimeHost, OpenCodexRealtimeHostInput } from "../voice/CodexRealtimeHost.ts";
import * as VoiceLiveService from "../voice/VoiceLiveService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as VoiceMcpServer from "./VoiceMcpServer.ts";

const providerToken = "provider-token";

const MainToolkit = Toolkit.make(
  Tool.make("main_probe", {
    description: "A tool that belongs only to /mcp.",
    success: Schema.Struct({ ok: Schema.Boolean }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);

const mainServer = McpHttpServer.layerMcpTransport(
  McpHttpServer.toolkitRegistration(
    MainToolkit,
    McpToolAccess.toLayer(MainToolkit, {
      main_probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
    }),
  ),
).pipe(
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(
    Layer.succeed(
      McpSessionRegistry.McpSessionRegistry,
      McpSessionRegistry.McpSessionRegistry.of({
        issue: () => Effect.die("unused"),
        touch: () => Effect.void,
        revokeProviderSession: () => Effect.void,
        revokeThread: () => Effect.void,
        revokeAll: Effect.void,
        resolve: (token) =>
          Effect.succeed(
            token === providerToken
              ? {
                  environmentId: EnvironmentId.make("environment-voice-test"),
                  requestNamespace: "provider-session",
                  thread: {
                    threadId: ThreadId.make("thread-voice-test"),
                    providerSessionId: "provider-session",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                  },
                  client: undefined,
                  capabilities: new Set(["orchestration"] as const),
                  issuedAt: 1,
                }
              : undefined,
          ),
      }),
    ),
  ),
);

const voiceLiveDependencies = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "t3code-voice-mcp-test-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  ServerSettings.layerTest(),
  Layer.succeed(
    ThreadManagementService.ThreadManagementService,
    {} as ThreadManagementService.ThreadManagementService["Service"],
  ),
  Layer.succeed(ProjectStore.ProjectStoreV2, {} as ProjectStore.ProjectStoreV2["Service"]),
);

/** A real voice broker whose realtime host only records what Codex would be handed. */
const makeVoiceLive = Effect.fn(function* () {
  const opened = yield* Queue.unbounded<OpenCodexRealtimeHostInput>();
  const openHost: VoiceLiveService.OpenVoiceRealtimeHost = (input) =>
    Effect.gen(function* () {
      yield* Queue.offer(opened, input);
      return {
        codexVersion: "0.150.0",
        start: () => Effect.void,
        stop: Effect.void,
        appendText: () => Effect.void,
      } satisfies CodexRealtimeHost;
    });
  const voiceLive = yield* VoiceLiveService.__testing
    .make({ openHost })
    .pipe(Effect.provide(voiceLiveDependencies));
  return { voiceLive, opened };
});

it.effect("keeps the /mcp and /mcp/voice tool catalogs apart", () =>
  Effect.gen(function* () {
    const { voiceLive, opened } = yield* makeVoiceLive();
    yield* HttpRouter.serve(
      Layer.mergeAll(
        mainServer,
        VoiceMcpServer.layer.pipe(
          Layer.provide(Layer.succeed(VoiceLiveService.VoiceLiveService, voiceLive)),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.build);

    const stream = yield* voiceLive.start(
      { offerSdp: "offer-sdp" },
      { sessionId: AuthSessionId.make("session-1"), rpcClientId: RpcClientId.make(1) },
    );
    yield* Stream.runDrain(stream).pipe(Effect.forkScoped);
    const mcp = (yield* Queue.take(opened)).mcp;
    assert.ok(mcp);
    const voiceToken = mcp.authorizationHeader.replace(/^Bearer\s+/, "");
    assert.isDefined(yield* voiceLive.resolveVoiceCredential(voiceToken));

    const httpClient = yield* HttpClient.HttpClient;

    const listTools = Effect.fn(function* (path: string, token: string) {
      const headers = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      };
      const initialize = yield* httpClient.post(path, {
        headers,
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      const sessionId = initialize.headers["mcp-session-id"];
      const response = yield* httpClient.post(path, {
        headers: {
          ...headers,
          ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
          "mcp-protocol-version": "2025-06-18",
        },
        body: HttpBody.text(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, "application/json"),
      });
      const body = (yield* response.json) as { result: { tools: Array<{ name: string }> } };
      return body.result.tools.map((tool) => tool.name).toSorted();
    });

    expect(yield* listTools("/mcp", providerToken)).toEqual(["main_probe"]);
    expect(yield* listTools("/mcp/voice", voiceToken)).toEqual([
      "find_project",
      "list_hosts",
      "run_t3_tool_on_all_hosts",
      "run_t3_tool_on_host",
    ]);
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
