import { DesktopBackendModeStateSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as DesktopBackendMode from "../../app/DesktopBackendMode.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../DesktopIpc.ts";

// Reports whether this launch runs a local backend, which can differ from the
// saved setting (see getBackendModeState).
export const getLocalEnvironmentEnabled = makeSyncIpcMethod({
  channel: IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.localEnvironment.getEnabled")(function* () {
    const backendMode = yield* DesktopBackendMode.DesktopBackendMode;
    return yield* backendMode.localEnvironmentEnabled;
  }),
});

export const getBackendModeState = makeSyncIpcMethod({
  channel: IpcChannels.GET_BACKEND_MODE_STATE_CHANNEL,
  result: DesktopBackendModeStateSchema,
  handler: Effect.fn("desktop.ipc.localEnvironment.getBackendModeState")(function* () {
    const backendMode = yield* DesktopBackendMode.DesktopBackendMode;
    return yield* backendMode.get;
  }),
});

export const setLocalEnvironmentEnabled = makeIpcMethod({
  channel: IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.localEnvironment.setEnabled")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const backendMode = yield* DesktopBackendMode.DesktopBackendMode;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const { source } = yield* backendMode.get;
    const change = yield* appSettings.setLocalEnvironmentEnabled(enabled);
    // A `--backend-mode` launch keeps its mode across relaunches, so the saved
    // setting only applies to launches without it.
    if (source === "cli") return;
    // Turning it on while attached to an existing server retries starting our
    // own backend, in case that server has since stopped.
    if (change.changed || (enabled && source === "existing-server")) {
      yield* lifecycle.relaunch(`localEnvironmentEnabled=${enabled}`);
    }
  }),
});

// A background service sharing this app's T3 home records its environment ID in the same state dir.
export const getHostEnvironmentId = makeIpcMethod({
  channel: IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.localEnvironment.getHostEnvironmentId")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const contents = yield* fileSystem
      .readFileString(environment.path.join(environment.stateDir, "environment-id"))
      .pipe(Effect.orElseSucceed(() => ""));
    return contents.trim() || null;
  }),
});
