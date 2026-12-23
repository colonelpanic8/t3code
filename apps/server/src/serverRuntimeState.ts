import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import {
  isProcessAlive,
  type PersistedServerRuntimeState,
  readPersistedServerRuntimeState,
  ServerRuntimeStateError,
} from "@t3tools/shared/serverRuntimeState";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { formatHostForUrl, isWildcardHost } from "@t3tools/shared/hostClassification";
import packageJson from "../package.json" with { type: "json" };
import type * as ServerConfig from "./config.ts";

export {
  PersistedServerRuntimeState,
  readPersistedServerRuntimeState,
  isProcessAlive,
  RuntimeConnectTunnel,
  ServerRuntimeStateError,
} from "@t3tools/shared/serverRuntimeState";

const runtimeOriginForConfig = (
  config: Pick<ServerConfig.ServerConfig["Service"], "host">,
  port: number,
): PersistedServerRuntimeState["origin"] => {
  const hostname =
    config.host && !isWildcardHost(config.host) ? formatHostForUrl(config.host) : "127.0.0.1";
  return `http://${hostname}:${port}`;
};

export const makePersistedServerRuntimeState = (input: {
  readonly config: Pick<
    ServerConfig.ServerConfig["Service"],
    "host" | "privateNetworkOnly" | "devUrl"
  > & { readonly environmentIdOverride?: string | undefined };
  readonly port: number;
  readonly serviceManaged?: boolean;
  readonly managedPolicy?: PersistedServerRuntimeState["managedPolicy"];
}): Effect.Effect<PersistedServerRuntimeState> =>
  Effect.map(DateTime.now, (now) => ({
    version: 1,
    pid: process.pid,
    ...(input.config.environmentIdOverride
      ? { environmentIdOverride: input.config.environmentIdOverride }
      : {}),
    ...(input.config.host ? { host: input.config.host } : {}),
    ...(input.config.privateNetworkOnly ? { privateNetworkOnly: true } : {}),
    port: input.port,
    origin: runtimeOriginForConfig(input.config, input.port),
    ...(input.config.devUrl ? { devUrl: input.config.devUrl.toString() } : {}),
    startedAt: DateTime.formatIso(now),
    ...(input.serviceManaged ? { serviceManaged: true } : {}),
    serverVersion: packageJson.version,
    ...(input.managedPolicy === undefined ? {} : { managedPolicy: input.managedPolicy }),
  }));

export const persistServerRuntimeState = (input: {
  readonly path: string;
  readonly state: PersistedServerRuntimeState;
}) =>
  writeFileStringAtomically({
    filePath: input.path,
    contents: `${JSON.stringify(input.state)}\n`,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ServerRuntimeStateError({
          operation: "persist",
          statePath: input.path,
          cause,
        }),
    ),
  );

export const clearPersistedServerRuntimeState = Effect.fn(
  "serverRuntimeState.clearPersistedServerRuntimeState",
)(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(path, { force: true }).pipe(
    Effect.mapError(
      (cause) =>
        new ServerRuntimeStateError({
          operation: "clear",
          statePath: path,
          cause,
        }),
    ),
    Effect.catchTags({
      ServerRuntimeStateError: (error) =>
        Effect.logWarning(error.message).pipe(
          Effect.annotateLogs({
            operation: error.operation,
            statePath: error.statePath,
            cause: error,
          }),
        ),
    }),
  );
});

const isExecutionEnvironmentDescriptor = Schema.is(ExecutionEnvironmentDescriptor);

/**
 * Whether a recorded server is another live process that still answers as a T3
 * server at its recorded origin. A crash can leave a record whose pid was since
 * reused, so a live pid alone is not proof of ownership.
 */
export const isRespondingServerRuntime = Effect.fn("serverRuntimeState.isRespondingServerRuntime")(
  function* (state: PersistedServerRuntimeState) {
    if (state.pid <= 0 || state.pid === process.pid || !isProcessAlive(state.pid)) {
      return false;
    }
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(
      new URL("/.well-known/t3/environment", state.origin).toString(),
    );
    if (response.status < 200 || response.status >= 300) {
      return false;
    }
    return isExecutionEnvironmentDescriptor(yield* response.json);
  },
  Effect.timeout(1_000),
  Effect.orElseSucceed(() => false),
  Effect.provide(FetchHttpClient.layer),
);
/**
 * The runtime record, only while its server process is alive. Read this before sending
 * credentials to the recorded origin: a killed server leaves its record behind, and
 * another process may own its port by now.
 */
export const readLiveServerRuntimeState = Effect.fn(
  "serverRuntimeState.readLiveServerRuntimeState",
)((path: string) =>
  readPersistedServerRuntimeState(path).pipe(
    Effect.map(Option.filter((state) => isProcessAlive(state.pid))),
  ),
);
