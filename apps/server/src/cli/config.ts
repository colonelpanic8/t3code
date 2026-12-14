// oxlint-disable effecttsgo/node-builtin-import -- the split runtime directory is opened with O_NOFOLLOW and fchmod, which the Effect FileSystem does not expose.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { isWildcardHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import {
  DEFAULT_SIGNAL_EXPORT,
  OtlpHeadersFromString,
  OtlpProtocol,
  type SignalExport,
} from "@t3tools/shared/observability";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import {
  type PersistedServerObservabilitySettings,
  parsePersistedServerObservabilitySettings,
} from "@t3tools/shared/serverSettings";
import {
  applyT3StorageDirectoryOverrides,
  type LegacyStorageMigratedError,
  resolveDefaultT3StorageRoots,
  resolveLegacyT3StorageRoots,
  resolveT3ClientStorageRoots,
  resolveT3ConfiguredPath,
  resolveT3StorageDirectoryOverrides,
  selectT3Storage,
  T3_STORAGE_LAYOUT_ENVIRONMENT_NAMES,
  T3CODE_CACHE_DIR_ENV,
  T3CODE_CONFIG_DIR_ENV,
  T3CODE_DATA_DIR_ENV,
  T3CODE_STATE_DIR_ENV,
  type T3StorageConfigurationError,
  type T3StorageDirectoryOverrides,
  type T3StorageProbeError,
  t3StoragePathExists,
  type T3StorageRoots,
} from "@t3tools/shared/storagePaths";
import { DesktopBackendBootstrap, PortSchema } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as LogLevel from "effect/LogLevel";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { Argument, Flag } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import { readBootstrapEnvelope } from "../bootstrap.ts";
import { resolveServiceLauncherMode } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import {
  isProcessAlive,
  isRespondingServerRuntime,
  readPersistedServerRuntimeState,
} from "../serverRuntimeState.ts";
import { isServerOwnershipHeld } from "../serverOwnership.ts";
import { readServerConfigFile } from "./serverConfigFile.ts";
import { resolveHostCliCommand } from "./invocation.ts";

const modeFlag = Flag.Literals("mode", ServerConfig.RuntimeMode.literals).pipe(
  Flag.withDescription("Runtime mode. `desktop` keeps loopback defaults unless overridden."),
  Flag.optional,
);
const portFlag = Flag.Int("port").pipe(
  Flag.withSchema(PortSchema),
  Flag.withDescription("Port for the HTTP/WebSocket server."),
  Flag.optional,
);
const hostFlag = Flag.String("host").pipe(
  Flag.withDescription("Host/interface to bind (for example 127.0.0.1, 0.0.0.0, or a Tailnet IP)."),
  Flag.optional,
);
export const baseDirFlag = Flag.String("base-dir").pipe(
  Flag.withDescription(
    "Use the legacy unified T3 Code directory layout; runtime state is stored under userdata (equivalent to T3CODE_HOME).",
  ),
  Flag.optional,
);
export const CliStorageLayout = Schema.Literals(["xdg", "legacy"]);
export type CliStorageLayout = typeof CliStorageLayout.Type;
const storageLayoutFlag = Flag.Literals("storage-layout", CliStorageLayout.literals).pipe(
  Flag.withDescription(
    "Force the XDG/platform-native split layout or the legacy unified layout instead of selecting automatically.",
  ),
  Flag.optional,
);
const serverConfigDirFlag = Flag.String("server-config-dir").pipe(
  Flag.withDescription(
    "Directory for settings.json, keybindings.json, and themes (equivalent to T3CODE_SERVER_CONFIG_DIR). Defaults to the base dir's state directory.",
  ),
  Flag.optional,
);
const serverDataDirFlag = Flag.String("server-data-dir").pipe(
  Flag.withDescription(
    "Directory for the database, secrets, attachments, logs, and worktrees (equivalent to T3CODE_SERVER_DATA_DIR). Defaults to the base dir's state directory, with worktrees beside it.",
  ),
  Flag.optional,
);
const serverCacheDirFlag = Flag.String("server-cache-dir").pipe(
  Flag.withDescription(
    "Directory for provider status caches (equivalent to T3CODE_SERVER_CACHE_DIR). Defaults to the base dir's caches directory.",
  ),
  Flag.optional,
);
const serverConfigFileFlag = Flag.String("server-config-file").pipe(
  Flag.withDescription(
    "JSON file of server options below flags and env vars (equivalent to T3CODE_SERVER_CONFIG_FILE). Defaults to server.json in the server config dir.",
  ),
  Flag.optional,
);
const devUrlFlag = Flag.String("dev-url").pipe(
  Flag.withSchema(Schema.URLFromString),
  Flag.withDescription("Dev web URL to proxy/redirect to (equivalent to VITE_DEV_SERVER_URL)."),
  Flag.optional,
);
const noBrowserFlag = Flag.Boolean("no-browser").pipe(
  Flag.withDescription("Disable automatic browser opening."),
  Flag.optional,
);
const bootstrapFdFlag = Flag.Int("bootstrap-fd").pipe(
  Flag.withSchema(Schema.Int),
  Flag.withDescription("Read one-time bootstrap secrets from the given file descriptor."),
  Flag.optional,
);
const autoBootstrapProjectFromCwdFlag = Flag.Boolean("auto-bootstrap-project-from-cwd").pipe(
  Flag.withDescription(
    "Create a project for the current working directory on startup when missing.",
  ),
  Flag.optional,
);
const logWebSocketEventsFlag = Flag.Boolean("log-websocket-events").pipe(
  Flag.withDescription(
    "Emit server-side logs for outbound WebSocket push traffic (equivalent to T3CODE_LOG_WS_EVENTS).",
  ),
  Flag.withAlias("log-ws-events"),
  Flag.optional,
);
const tailscaleServeFlag = Flag.Boolean("tailscale-serve").pipe(
  Flag.withDescription(
    "Configure Tailscale Serve to expose this backend over HTTPS on the Tailnet.",
  ),
  Flag.optional,
);
const tailscaleServePortFlag = Flag.Int("tailscale-serve-port").pipe(
  Flag.withSchema(PortSchema),
  Flag.withDescription("HTTPS port for Tailscale Serve when --tailscale-serve is enabled."),
  Flag.optional,
);
export const sharedSettingsFileFlag = Flag.String("server-shared-settings-file").pipe(
  Flag.withDescription(
    "Read-only settings file applied beneath this machine's settings.json, for settings kept in a dotfiles repository (equivalent to T3CODE_SERVER_SHARED_SETTINGS_FILE).",
  ),
  Flag.optional,
);
const lanFlag = Flag.Boolean("lan").pipe(
  Flag.withDescription(
    "Accept connections from your local network and tailnet, not only this machine (equivalent to T3CODE_LAN).",
  ),
  Flag.optional,
);

export const traceFileConfig = Config.String("T3CODE_TRACE_FILE").pipe(
  Config.option,
  Config.map(Option.getOrUndefined),
);
export const traceMaxFilesConfig = Config.Int("T3CODE_TRACE_MAX_FILES").pipe(
  Config.option,
  Config.map(Option.getOrUndefined),
);
export const DEFAULT_TRACE_MAX_FILES = 10;

// No defaults here: unset values fall through to the server config file.

const EnvServerConfig = Config.all({
  logLevel: Config.LogLevel("T3CODE_LOG_LEVEL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  traceMinLevel: Config.LogLevel("T3CODE_TRACE_MIN_LEVEL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  traceTimingEnabled: Config.Boolean("T3CODE_TRACE_TIMING_ENABLED").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  traceFile: traceFileConfig,
  traceMaxBytes: Config.Int("T3CODE_TRACE_MAX_BYTES").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  traceMaxFiles: traceMaxFilesConfig,
  traceBatchWindowMs: Config.Int("T3CODE_TRACE_BATCH_WINDOW_MS").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpTracesUrl: Config.String("T3CODE_OTLP_TRACES_URL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpMetricsUrl: Config.String("T3CODE_OTLP_METRICS_URL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpLogsUrl: Config.String("T3CODE_OTLP_LOGS_URL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpExportIntervalMs: Config.Int("T3CODE_OTLP_EXPORT_INTERVAL_MS").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpHeaders: Config.schema(OtlpHeadersFromString, "T3CODE_OTLP_HEADERS").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  otlpProtocol: Config.schema(OtlpProtocol, "T3CODE_OTLP_PROTOCOL").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  mode: Config.schema(ServerConfig.RuntimeMode, "T3CODE_MODE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  port: Config.Port("T3CODE_PORT").pipe(Config.option, Config.map(Option.getOrUndefined)),
  host: Config.String("T3CODE_HOST").pipe(Config.option, Config.map(Option.getOrUndefined)),
  managedAccessToken: Config.Redacted("T3CODE_MANAGED_ACCESS_TOKEN").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  managedAccessTokenFile: Config.String("T3CODE_MANAGED_ACCESS_TOKEN_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  environmentIdOverride: Config.String("T3CODE_ENVIRONMENT_ID").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  managedSettingsFile: Config.String("T3CODE_MANAGED_SETTINGS_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  managedKeybindingsFile: Config.String("T3CODE_MANAGED_KEYBINDINGS_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  fleetManifestFile: Config.String("T3CODE_FLEET_MANIFEST_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  managedPeerLinksFile: Config.String("T3CODE_MANAGED_PEER_LINKS_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  devUrl: Config.URL("VITE_DEV_SERVER_URL").pipe(Config.option, Config.map(Option.getOrUndefined)),
  devAllowedOrigins: Config.String("T3CODE_DEV_ALLOWED_ORIGINS").pipe(
    Config.withDefault(""),
    Config.map((value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ),
  noBrowser: Config.Boolean("T3CODE_NO_BROWSER").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  bootstrapFd: Config.Int("T3CODE_BOOTSTRAP_FD").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  autoBootstrapProjectFromCwd: Config.Boolean("T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  logWebSocketEvents: Config.Boolean("T3CODE_LOG_WS_EVENTS").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  tailscaleServeEnabled: Config.Boolean("T3CODE_TAILSCALE_SERVE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  tailscaleServePort: Config.Port("T3CODE_TAILSCALE_SERVE_PORT").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  sharedSettingsFile: Config.String("T3CODE_SERVER_SHARED_SETTINGS_FILE").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  lan: Config.Boolean("T3CODE_LAN").pipe(Config.option, Config.map(Option.getOrUndefined)),
});

const DevAuthTokenConfig = Config.Redacted("T3CODE_DEV_AUTH_TOKEN").pipe(
  Config.map((token) => Redacted.make(Redacted.value(token).trim())),
  Config.mapEffect((token) =>
    Redacted.value(token).length === 0 || Redacted.value(token).length >= 32
      ? Effect.succeed(token)
      : Effect.fail(
          new Config.ConfigError(
            new Schema.SchemaError(
              new SchemaIssue.InvalidValue({
                message: "T3CODE_DEV_AUTH_TOKEN must contain at least 32 characters.",
              }),
            ),
          ),
        ),
  ),
  Config.option,
  Config.map(Option.filter((token) => Redacted.value(token).length > 0)),
  Config.map(Option.getOrUndefined),
);

const nonEmptyEnv = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map(Option.filter((value) => value.trim().length > 0)),
  );

const optionalEnv = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.getOrUndefined));

const ServerLocationEnv = Config.all({
  serverConfigDir: nonEmptyEnv("T3CODE_SERVER_CONFIG_DIR"),
  serverDataDir: nonEmptyEnv("T3CODE_SERVER_DATA_DIR"),
  serverCacheDir: nonEmptyEnv("T3CODE_SERVER_CACHE_DIR"),
  serverConfigFile: nonEmptyEnv("T3CODE_SERVER_CONFIG_FILE"),
});

/** The storage layout selectors and the platform variables behind the split layout's defaults. */
const StorageLayoutEnv = Config.all(
  Object.fromEntries(T3_STORAGE_LAYOUT_ENVIRONMENT_NAMES.map((name) => [name, optionalEnv(name)])),
);

/** Where the server keeps its files. Each value is a flag that wins over its env var. */
export interface CliServerLocationFlags {
  readonly baseDir: Option.Option<string>;
  readonly storageLayout?: Option.Option<CliStorageLayout>;
  readonly serverConfigDir?: Option.Option<string>;
  readonly serverDataDir?: Option.Option<string>;
  readonly serverCacheDir?: Option.Option<string>;
  readonly serverConfigFile?: Option.Option<string>;
}

export class ServerLocationSelectorConflictError extends Schema.TaggedError<ServerLocationSelectorConflictError>()(
  "ServerLocationSelectorConflictError",
  {
    override: Schema.String,
    overrideDir: Schema.String,
    selector: Schema.String,
    selectorDir: Schema.String,
  },
) {
  override get message(): string {
    return `${this.override} names '${this.overrideDir}' but ${this.selector} names '${this.selectorDir}' for the same files. Unset one, or point both at the same directory.`;
  }
}

export class RuntimeDirectoryOpenError extends Schema.TaggedError<RuntimeDirectoryOpenError>()(
  "RuntimeDirectoryOpenError",
  {
    runtimeDir: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Refusing to use runtime directory '${this.runtimeDir}' because it could not be opened without following symbolic links.`;
  }
}

export class RuntimeDirectoryNotADirectoryError extends Schema.TaggedError<RuntimeDirectoryNotADirectoryError>()(
  "RuntimeDirectoryNotADirectoryError",
  {
    runtimeDir: Schema.String,
  },
) {
  override get message(): string {
    return `Refusing to use runtime directory '${this.runtimeDir}' because it is not a directory.`;
  }
}

export class RuntimeDirectoryOwnerMismatchError extends Schema.TaggedError<RuntimeDirectoryOwnerMismatchError>()(
  "RuntimeDirectoryOwnerMismatchError",
  {
    runtimeDir: Schema.String,
    expectedUserId: Schema.Number,
    actualUserId: Schema.Number,
  },
) {
  override get message(): string {
    return `Refusing to use runtime directory '${this.runtimeDir}' because it is owned by user ${this.actualUserId} instead of ${this.expectedUserId}.`;
  }
}

export class RuntimeDirectoryChmodError extends Schema.TaggedError<RuntimeDirectoryChmodError>()(
  "RuntimeDirectoryChmodError",
  {
    runtimeDir: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to restrict runtime directory '${this.runtimeDir}' permissions.`;
  }
}

const prepareSplitRuntimeDirectory = Effect.fn("prepareSplitRuntimeDirectory")(function* (
  runtimeDir: string,
  userId: number,
) {
  yield* Effect.tryPromise({
    try: () => NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 }),
    catch: (cause) =>
      new RuntimeDirectoryOpenError({
        runtimeDir,
        cause,
      }),
  });

  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () =>
        NodeFSP.open(
          runtimeDir,
          NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW,
        ),
      catch: (cause) =>
        new RuntimeDirectoryOpenError({
          runtimeDir,
          cause,
        }),
    }),
    (handle) =>
      Effect.gen(function* () {
        const stat = yield* Effect.tryPromise({
          try: () => handle.stat(),
          catch: (cause) =>
            new RuntimeDirectoryOpenError({
              runtimeDir,
              cause,
            }),
        });
        if (!stat.isDirectory()) {
          return yield* new RuntimeDirectoryNotADirectoryError({
            runtimeDir,
          });
        }
        if (stat.uid !== userId) {
          return yield* new RuntimeDirectoryOwnerMismatchError({
            runtimeDir,
            expectedUserId: userId,
            actualUserId: stat.uid,
          });
        }
        yield* Effect.tryPromise({
          try: () => handle.chmod(0o700),
          catch: (cause) =>
            new RuntimeDirectoryChmodError({
              runtimeDir,
              cause,
            }),
        });
      }),
    (handle) => Effect.promise(() => handle.close()).pipe(Effect.ignore),
  );
});

/** Each selector a location override shares files with: the data dir also holds split state. */
const OVERRIDE_SELECTORS = [
  {
    category: "configDir",
    override: "--server-config-dir/T3CODE_SERVER_CONFIG_DIR",
    selector: T3CODE_CONFIG_DIR_ENV,
    selectorDir: "configDir",
  },
  {
    category: "dataDir",
    override: "--server-data-dir/T3CODE_SERVER_DATA_DIR",
    selector: T3CODE_DATA_DIR_ENV,
    selectorDir: "dataDir",
  },
  {
    category: "dataDir",
    override: "--server-data-dir/T3CODE_SERVER_DATA_DIR",
    selector: T3CODE_STATE_DIR_ENV,
    selectorDir: "stateDir",
  },
  {
    category: "cacheDir",
    override: "--server-cache-dir/T3CODE_SERVER_CACHE_DIR",
    selector: T3CODE_CACHE_DIR_ENV,
    selectorDir: "cacheDir",
  },
] as const satisfies ReadonlyArray<{
  readonly category: keyof ServerConfig.ServerLocationOverrides;
  readonly override: string;
  readonly selector: string;
  readonly selectorDir: keyof T3StorageDirectoryOverrides;
}>;

const storagePathOperations = (path: Path.Path) => ({
  join: (...paths: ReadonlyArray<string>) => path.join(...paths),
  resolve: (...paths: ReadonlyArray<string>) => path.resolve(...paths),
  isAbsolute: (candidate: string) => path.isAbsolute(candidate),
});

const resolveStorageSelectors = Effect.fn(function* (homeDirectory: string) {
  const path = yield* Path.Path;
  return resolveT3StorageDirectoryOverrides({
    environment: yield* StorageLayoutEnv,
    homeDirectory,
    path: storagePathOperations(path),
  });
});

const resolveLocationOverride = Effect.fn(function* (
  flag: Option.Option<string> | undefined,
  env: Option.Option<string>,
) {
  const raw = Option.orElse(
    Option.filter(flag ?? Option.none(), (value) => value.trim().length > 0),
    () => env,
  );
  if (Option.isNone(raw)) return undefined;
  const path = yield* Path.Path;
  return path.resolve(yield* expandHomePath(raw.value.trim()));
});

/** The config, data, and cache overrides from flags, then env. */
export const resolveServerLocationOverrides = Effect.fn(function* (flags: CliServerLocationFlags) {
  const env = yield* ServerLocationEnv;
  return {
    configDir: yield* resolveLocationOverride(flags.serverConfigDir, env.serverConfigDir),
    dataDir: yield* resolveLocationOverride(flags.serverDataDir, env.serverDataDir),
    cacheDir: yield* resolveLocationOverride(flags.serverCacheDir, env.serverCacheDir),
  } satisfies ServerConfig.ServerLocationOverrides;
});

/**
 * The overrides win over the split layout's directories, so a selector naming
 * another directory for the same files is a conflict rather than something to
 * pick between silently. The legacy layout ignores the selectors.
 */
const rejectSelectorConflicts = Effect.fn(function* (
  overrides: ServerConfig.ServerLocationOverrides,
) {
  const selectors = yield* resolveStorageSelectors(yield* HostProcess.HomeDirectory);
  for (const pair of OVERRIDE_SELECTORS) {
    const overrideDir = overrides[pair.category];
    const selectorDir = selectors[pair.selectorDir];
    if (overrideDir !== undefined && selectorDir !== undefined && overrideDir !== selectorDir) {
      return yield* new ServerLocationSelectorConflictError({
        override: pair.override,
        overrideDir,
        selector: pair.selector,
        selectorDir,
      });
    }
  }
});

export interface StorageHost {
  readonly homeDirectory: string;
  readonly temporaryDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
}

export const currentStorageHost = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  return {
    homeDirectory: yield* HostProcess.HomeDirectory,
    temporaryDirectory: NodeOS.tmpdir(),
    platform,
    userId: platform === "win32" ? undefined : NodeOS.userInfo().uid,
  } satisfies StorageHost;
});

const storageHostInput = Effect.fn(function* (host: StorageHost, isDevelopment: boolean) {
  const path = yield* Path.Path;
  return {
    platform: host.platform,
    homeDirectory: host.homeDirectory,
    temporaryDirectory: host.temporaryDirectory,
    ...(host.userId === undefined ? {} : { userId: host.userId }),
    isDevelopment,
    environment: yield* StorageLayoutEnv,
    path: storagePathOperations(path),
  };
});

/** The split roots for this host: platform defaults with any T3CODE_*_DIR selectors applied. */
export const resolveSplitStorageRoots = Effect.fn("resolveSplitStorageRoots")(function* (input: {
  readonly isDevelopment: boolean;
  readonly host: StorageHost;
}) {
  const storageInput = yield* storageHostInput(input.host, input.isDevelopment);
  return applyT3StorageDirectoryOverrides(
    resolveDefaultT3StorageRoots(storageInput),
    resolveT3StorageDirectoryOverrides(storageInput),
  );
});

/** The directories a desktop client uses next to a server on `serverRoots`. */
export const resolveClientStorageRoots = Effect.fn("resolveClientStorageRoots")(function* (input: {
  readonly serverRoots: T3StorageRoots;
  readonly isDevelopment: boolean;
  readonly host: StorageHost;
}) {
  return resolveT3ClientStorageRoots({
    ...(yield* storageHostInput(input.host, input.isDevelopment)),
    serverRoots: input.serverRoots,
  });
});

/** The storage a server uses, before any location override. */
export interface ServerStorage {
  readonly roots: T3StorageRoots;
  /** Legacy only: a named home keeps `userdata` even in development. */
  readonly baseDirIsExplicit: boolean;
  /** An initialized ~/.t3 the selected split layout leaves unused. */
  readonly shadowedLegacyStateDir?: string | undefined;
}

/** The storage a server started with these flags would use; see `selectT3Storage`. */
export const resolveServerStorage = Effect.fn("resolveServerStorage")(function* (input: {
  readonly baseDir: Option.Option<string>;
  readonly storageLayout: Option.Option<CliStorageLayout>;
  readonly isDevelopment: boolean;
  readonly bootstrap?: Pick<DesktopBackendBootstrap, "storageRoots" | "t3Home"> | undefined;
  readonly host: StorageHost;
}): Effect.fn.Return<
  ServerStorage,
  | Config.ConfigError
  | T3StorageConfigurationError
  | T3StorageProbeError
  | LegacyStorageMigratedError,
  Path.Path
> {
  const path = yield* Path.Path;
  const storageInput = yield* storageHostInput(input.host, input.isDevelopment);
  const bootstrapHome = resolveT3ConfiguredPath(
    input.bootstrap?.t3Home,
    input.host.homeDirectory,
    storageInput.path,
  );
  const selection = selectT3Storage({
    ...storageInput,
    baseDir: Option.getOrUndefined(input.baseDir),
    forcedLayout: Option.getOrUndefined(input.storageLayout),
    pinned:
      input.bootstrap?.storageRoots ??
      (bootstrapHome === undefined
        ? undefined
        : resolveLegacyT3StorageRoots({
            baseDir: bootstrapHome,
            stateDirectoryName: input.isDevelopment ? "dev" : "userdata",
            path,
          })),
    exists: t3StoragePathExists,
  });
  switch (selection._tag) {
    case "Conflict":
    case "ProbeFailed":
    case "Retired":
      return yield* selection.error;
    case "Selected":
      return selection;
  }
});

/** Every server path for `storage`, each location override winning for its category. */
export const deriveServerStoragePaths = Effect.fn(function* (
  storage: ServerStorage,
  devUrl: URL | undefined,
  overrides: ServerConfig.ServerLocationOverrides,
) {
  const { roots } = storage;
  if (roots.layout === "split") yield* rejectSelectorConflicts(overrides);
  if (roots.layout === "legacy") {
    return {
      baseDir: roots.legacyBaseDir,
      derivedPaths: yield* ServerConfig.deriveServerPaths(roots.legacyBaseDir, devUrl, {
        baseDirIsExplicit: storage.baseDirIsExplicit,
        ...overrides,
      }),
    };
  }
  return {
    baseDir: roots.dataDir,
    derivedPaths: yield* ServerConfig.deriveServerPaths(roots.dataDir, devUrl, {
      configDir: overrides.configDir ?? roots.configDir,
      dataDir: overrides.dataDir ?? roots.dataDir,
      cacheDir: overrides.cacheDir ?? roots.cacheDir,
      // A data dir override carries the state and the runtime file, as it does
      // in the legacy layout, so a server with its own data dir is told apart.
      split: {
        stateDir: overrides.dataDir ?? roots.stateDir,
        runtimeDir: overrides.dataDir ?? roots.runtimeDir,
      },
    }),
  };
});

/**
 * Resolves the storage layout and every server path, so the CLI and server agree.
 * `ignoreLocationOverrides` derives paths from the layout alone, as the
 * background service records only the layout's directories.
 */
export const resolveServerLocations = Effect.fn(function* (
  flags: CliServerLocationFlags,
  options: {
    readonly devUrl: URL | undefined;
    readonly bootstrap?: Pick<DesktopBackendBootstrap, "storageRoots" | "t3Home"> | undefined;
    readonly ignoreLocationOverrides?: boolean | undefined;
    readonly host?: StorageHost | undefined;
  },
) {
  const storage = yield* resolveServerStorage({
    baseDir: flags.baseDir,
    storageLayout: flags.storageLayout ?? Option.none(),
    isDevelopment: options.devUrl !== undefined,
    bootstrap: options.bootstrap,
    host: options.host ?? (yield* currentStorageHost),
  });
  const overrides = options.ignoreLocationOverrides
    ? {}
    : yield* resolveServerLocationOverrides(flags);
  return { storage, ...(yield* deriveServerStoragePaths(storage, options.devUrl, overrides)) };
});

/** The server config file named by the flag or env var, else server.json in `configDir`. */
export const resolveServerConfigFilePath = Effect.fn(function* (
  flags: CliServerLocationFlags,
  configDir: string,
) {
  const env = yield* ServerLocationEnv;
  const named = yield* resolveLocationOverride(flags.serverConfigFile, env.serverConfigFile);
  const path = yield* Path.Path;
  return { path: named ?? path.join(configDir, "server.json"), explicit: named !== undefined };
});

/** Reads the server config file. It holds options only, never locations. */
export const loadServerConfigFile = Effect.fn(function* (
  flags: CliServerLocationFlags,
  configDir: string,
) {
  const file = yield* resolveServerConfigFilePath(flags, configDir);
  const read = yield* readServerConfigFile(file.path, { explicit: file.explicit });
  return { path: file.path, ...read };
});

export interface CliServerFlags extends CliServerLocationFlags {
  readonly mode: Option.Option<ServerConfig.RuntimeMode>;
  readonly port: Option.Option<number>;
  readonly host: Option.Option<string>;
  readonly cwd: Option.Option<string>;
  readonly devUrl: Option.Option<URL>;
  readonly noBrowser: Option.Option<boolean>;
  readonly bootstrapFd: Option.Option<number>;
  readonly autoBootstrapProjectFromCwd: Option.Option<boolean>;
  readonly logWebSocketEvents: Option.Option<boolean>;
  readonly tailscaleServeEnabled: Option.Option<boolean>;
  readonly tailscaleServePort: Option.Option<number>;
  readonly sharedSettingsFile: Option.Option<string>;
  readonly lan: Option.Option<boolean>;
}

export interface CliAuthLocationFlags extends CliServerLocationFlags {
  readonly devUrl?: Option.Option<URL>;
  readonly sharedSettingsFile?: Option.Option<string>;
}

export const serverLocationFlags = {
  baseDir: baseDirFlag,
  storageLayout: storageLayoutFlag,
  serverConfigDir: serverConfigDirFlag,
  serverDataDir: serverDataDirFlag,
  serverCacheDir: serverCacheDirFlag,
} as const;

/** For commands that read the server config file as well as the server's files. */
export const serverConfigFileFlags = {
  ...serverLocationFlags,
  serverConfigFile: serverConfigFileFlag,
} as const;
export const authLocationFlags = {
  ...serverConfigFileFlags,
  devUrl: devUrlFlag,
} as const;
/**
 * Commands that manage the install (service, update, uninstall) record only
 * the storage layout's directories, so they take no server location overrides.
 */

export const installLocationFlags = {
  baseDir: baseDirFlag,
  storageLayout: storageLayoutFlag,
} as const;

export const sharedServerCommandFlags = {
  mode: modeFlag,
  port: portFlag,
  host: hostFlag,
  ...serverConfigFileFlags,
  cwd: Argument.String("cwd").pipe(
    Argument.withDescription(
      "Working directory for provider sessions (defaults to the current directory).",
    ),
    Argument.optional,
  ),
  devUrl: devUrlFlag,
  noBrowser: noBrowserFlag,
  bootstrapFd: bootstrapFdFlag,
  autoBootstrapProjectFromCwd: autoBootstrapProjectFromCwdFlag,
  logWebSocketEvents: logWebSocketEventsFlag,
  tailscaleServeEnabled: tailscaleServeFlag,
  tailscaleServePort: tailscaleServePortFlag,
  sharedSettingsFile: sharedSettingsFileFlag,
  lan: lanFlag,
} as const;

const resolveOptionPrecedence = <Value>(
  ...values: ReadonlyArray<Option.Option<Value>>
): Option.Option<Value> => Option.firstSomeOf(values);

const readSettingsFile = Effect.fn(function* (settingsPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(settingsPath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return "";
  return yield* fs.readFileString(settingsPath).pipe(Effect.orElseSucceed(() => ""));
});

const decodeObservabilityDocument = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Struct({ observability: Schema.Record(Schema.String, Schema.Unknown) })),
);

const loadPersistedObservabilitySettings = Effect.fn(function* (
  settingsPath: string,
  sharedSettingsPath: string | undefined,
) {
  const localRaw = yield* readSettingsFile(settingsPath);
  const local = parsePersistedServerObservabilitySettings(localRaw);
  if (sharedSettingsPath === undefined) return local;
  const shared = parsePersistedServerObservabilitySettings(
    yield* readSettingsFile(sharedSettingsPath),
  );
  // A key settings.json holds wins even when empty, which turns the export off.
  const localKeys = Option.match(decodeObservabilityDocument(localRaw), {
    onNone: () => ({}),
    onSome: (document) => document.observability,
  });
  const pick = (key: keyof PersistedServerObservabilitySettings) =>
    Object.hasOwn(localKeys, key) ? local[key] : shared[key];
  return {
    otlpTracesUrl: pick("otlpTracesUrl"),
    otlpMetricsUrl: pick("otlpMetricsUrl"),
    otlpLogsUrl: pick("otlpLogsUrl"),
  } satisfies PersistedServerObservabilitySettings;
});

export const normalizeServerCwdArgument = Effect.fn("config.normalizeServerCwdArgument")(function* (
  argument: string,
) {
  const cwd = argument.trimEnd();
  const trimmed = cwd.trimStart();
  if (cwd === trimmed || trimmed === "." || trimmed === "..") return trimmed;
  const path = yield* Path.Path;
  return path.parse(yield* expandHomePath(trimmed)).root === "" ? cwd : trimmed;
});

const resolveManagedAccessToken = Effect.fn("config.resolveManagedAccessToken")(function* (
  inlineToken: Redacted.Redacted<string> | undefined,
  tokenFile: string | undefined,
) {
  const trimmed = inlineToken === undefined ? "" : Redacted.value(inlineToken).trim();
  const token = trimmed.length > 0 ? Redacted.make(trimmed) : undefined;
  const file = tokenFile?.trim() || undefined;
  if (file === undefined) {
    return token;
  }
  if (token !== undefined) {
    return yield* new CliError.UserError({
      cause:
        "Set only one of T3CODE_MANAGED_ACCESS_TOKEN and T3CODE_MANAGED_ACCESS_TOKEN_FILE, not both.",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(file).pipe(
    Effect.mapError(
      (cause) =>
        new CliError.UserError({
          cause,
          userMessage: `T3CODE_MANAGED_ACCESS_TOKEN_FILE could not be read (${cause.reason._tag}): ${file}`,
        }),
    ),
  );
  const fileToken = contents.trim();
  if (fileToken.length === 0) {
    return yield* new CliError.UserError({
      cause: `T3CODE_MANAGED_ACCESS_TOKEN_FILE is empty: ${file}`,
    });
  }
  return Redacted.make(fileToken);
});

export const resolveServerConfig = Effect.fn("config.resolveServerConfig")(function* (
  flags: CliServerFlags,
  cliLogLevel: Option.Option<LogLevel.LogLevel>,
  options?: {
    readonly startupPresentation?: ServerConfig.StartupPresentation;
    readonly forceAutoBootstrapProjectFromCwd?: boolean;
    readonly rejectRunningServer?: boolean;
    readonly prepareDirectories?: boolean;
    readonly storageHost?: StorageHost;
    readonly intent?: "start-server" | "manage-auth";
    readonly selectAutomaticPort?: (
      preferred: number,
      host: string | undefined,
    ) => Effect.Effect<number, NetService.NetError | CliError.UserError>;
  },
) {
  const { findAvailablePort } = yield* NetService.NetService;
  const selectAutomaticPort = options?.selectAutomaticPort ?? findAvailablePort;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const env = yield* EnvServerConfig;
  const normalizedFlags = {
    mode: flags.mode ?? Option.none(),
    port: flags.port ?? Option.none(),
    host: flags.host ?? Option.none(),
    baseDir: flags.baseDir ?? Option.none(),
    storageLayout: flags.storageLayout ?? Option.none(),
    serverConfigDir: flags.serverConfigDir ?? Option.none(),
    serverDataDir: flags.serverDataDir ?? Option.none(),
    serverCacheDir: flags.serverCacheDir ?? Option.none(),
    serverConfigFile: flags.serverConfigFile ?? Option.none(),
    cwd: flags.cwd ?? Option.none(),
    devUrl: flags.devUrl ?? Option.none(),
    noBrowser: flags.noBrowser ?? Option.none(),
    bootstrapFd: flags.bootstrapFd ?? Option.none(),
    autoBootstrapProjectFromCwd: flags.autoBootstrapProjectFromCwd ?? Option.none(),
    logWebSocketEvents: flags.logWebSocketEvents ?? Option.none(),
    tailscaleServeEnabled: flags.tailscaleServeEnabled ?? Option.none(),
    tailscaleServePort: flags.tailscaleServePort ?? Option.none(),
    sharedSettingsFile: flags.sharedSettingsFile ?? Option.none(),
    lan: flags.lan ?? Option.none(),
  } satisfies CliServerFlags;
  const bootstrapFd = Option.getOrUndefined(normalizedFlags.bootstrapFd) ?? env.bootstrapFd;
  const bootstrapEnvelope =
    bootstrapFd !== undefined
      ? yield* readBootstrapEnvelope(DesktopBackendBootstrap, bootstrapFd)
      : Option.none();
  const bootstrap = Option.getOrUndefined(bootstrapEnvelope);
  const devUrl = Option.getOrElse(
    resolveOptionPrecedence(normalizedFlags.devUrl, Option.fromUndefinedOr(env.devUrl)),
    () => undefined,
  );
  const storageHost = options?.storageHost ?? (yield* currentStorageHost);
  const { baseDir, derivedPaths, storage } = yield* resolveServerLocations(normalizedFlags, {
    devUrl,
    bootstrap,
    host: storageHost,
  });
  const serverConfigFile = yield* loadServerConfigFile(normalizedFlags, derivedPaths.configDir);
  const file = serverConfigFile.options;

  const mode: ServerConfig.RuntimeMode = Option.getOrElse(
    resolveOptionPrecedence(
      normalizedFlags.mode,
      Option.fromUndefinedOr(env.mode),
      Option.fromUndefinedOr(bootstrap?.mode),
      Option.fromUndefinedOr(file.mode),
    ),
    () => "web",
  );

  const devAuthToken =
    mode === "web" && devUrl !== undefined ? yield* DevAuthTokenConfig : undefined;
  const rawCwd = Option.isSome(normalizedFlags.cwd)
    ? yield* normalizeServerCwdArgument(normalizedFlags.cwd.value)
    : process.cwd();
  const cwd = path.resolve(yield* expandHomePath(rawCwd));
  if (options?.intent !== "manage-auth") {
    // An interactive CLI must not start over a discovered server. Lifetime locking
    // and supervisor handoff are separate; this preflight cannot arbitrate two starts.
    if (options?.rejectRunningServer && mode === "web") {
      const runtime = yield* readPersistedServerRuntimeState(derivedPaths.serverRuntimeStatePath);
      // A killed container can leave a record whose PID is now ours or an unrelated process's.
      // Lock-aware records are live only while their owner still holds the lock.
      if (
        Option.isSome(runtime) &&
        runtime.value.pid > 0 &&
        runtime.value.pid !== process.pid &&
        isProcessAlive(runtime.value.pid) &&
        (runtime.value.ownerId === undefined ||
          isServerOwnershipHeld(derivedPaths.serverRuntimeStatePath))
      ) {
        // Bare `t3 pair` prefers a linked worktree's `.t3`, so always name this home.
        const { command: pairCommand } = yield* resolveHostCliCommand("pair", [
          "--base-dir",
          baseDir,
        ]);
        return yield* new CliError.UserError({
          cause: `A T3 Code server is already running for ${baseDir} (pid ${runtime.value.pid}, ${runtime.value.origin}). To open it, run \`${pairCommand}\` and open the pairing URL it prints. To start another server, stop this one first or use a different --base-dir.`,
        });
      }
    } else {
      // Supervised (`t3 serve`) and desktop-spawned servers restart after crashes,
      // so they yield only to a server that still answers at its recorded origin.
      const runtime = yield* readPersistedServerRuntimeState(derivedPaths.serverRuntimeStatePath);
      if (Option.isSome(runtime) && (yield* isRespondingServerRuntime(runtime.value))) {
        return yield* new CliError.UserError({
          cause: `Another T3 Code server (pid ${runtime.value.pid}, ${runtime.value.origin}) already owns ${baseDir}. Two servers sharing one T3 home corrupt its state. Stop that server or use a different --base-dir.`,
        });
      }
    }
  }
  const serverTracePath = env.traceFile ?? file.traceFile ?? derivedPaths.serverTracePath;
  if (options?.prepareDirectories !== false) {
    yield* fs.makeDirectory(cwd, { recursive: true });
    if (
      storageHost.platform !== "win32" &&
      derivedPaths.layout === "split" &&
      // A data dir override is the user's own directory, not a runtime dir to lock down.
      derivedPaths.runtimeDir === storage.roots.runtimeDir &&
      storageHost.userId !== undefined
    ) {
      yield* prepareSplitRuntimeDirectory(derivedPaths.runtimeDir, storageHost.userId);
    }
    yield* ServerConfig.ensureServerDirectories(derivedPaths);
    yield* fs.makeDirectory(path.dirname(serverTracePath), { recursive: true });
  }
  const rawSharedSettingsFile = Option.getOrUndefined(
    resolveOptionPrecedence(
      normalizedFlags.sharedSettingsFile,
      Option.fromUndefinedOr(env.sharedSettingsFile),
    ).pipe(Option.filter((value) => value.trim().length > 0)),
  );
  const sharedSettingsPath =
    rawSharedSettingsFile === undefined
      ? undefined
      : path.resolve(yield* expandHomePath(rawSharedSettingsFile.trim()));
  const persistedObservabilitySettings = yield* loadPersistedObservabilitySettings(
    derivedPaths.settingsPath,
    sharedSettingsPath,
  );
  const startupPresentation = options?.startupPresentation ?? "browser";
  const isHeadlessStartup = startupPresentation === "headless";
  const noBrowser = Option.getOrElse(
    resolveOptionPrecedence(
      isHeadlessStartup ? Option.some(true) : Option.none(),
      normalizedFlags.noBrowser,
      Option.fromUndefinedOr(env.noBrowser),
      Option.fromUndefinedOr(bootstrap?.noBrowser),
      Option.fromUndefinedOr(file.noBrowser),
    ),
    () => mode === "desktop",
  );
  const desktopBootstrapToken = bootstrap?.desktopBootstrapToken;
  const desktopBootstrapSecret = bootstrap?.desktopBootstrapSecret;
  const desktopReadinessSecret = bootstrap?.desktopReadinessSecret;
  const shellEnvironmentPrepared = bootstrap?.shellEnvironmentPrepared;
  const managedAccessToken = yield* resolveManagedAccessToken(
    env.managedAccessToken,
    env.managedAccessTokenFile,
  );
  const environmentIdOverride = env.environmentIdOverride?.trim() || undefined;
  const managedSettingsPath = env.managedSettingsFile?.trim() || undefined;
  const managedKeybindingsPath = env.managedKeybindingsFile?.trim() || undefined;
  const fleetManifestPath = env.fleetManifestFile?.trim() || undefined;
  const managedPeerLinksPath = env.managedPeerLinksFile?.trim() || undefined;
  const desktopTelemetryFd = bootstrap?.desktopTelemetryFd;
  const desktopTelemetryControlFd = bootstrap?.desktopTelemetryControlFd;
  const desktopAppUpdate = bootstrap?.desktopAppUpdate;
  const desktopBrowserFd = bootstrap?.desktopBrowserFd;
  const desktopBrowserControlFd = bootstrap?.desktopBrowserControlFd;
  const resourceMonitorPath = bootstrap?.resourceMonitorPath;
  const autoBootstrapProjectFromCwd = Option.getOrElse(
    resolveOptionPrecedence(
      Option.fromUndefinedOr(options?.forceAutoBootstrapProjectFromCwd),
      isHeadlessStartup ? Option.some(false) : Option.none(),
      normalizedFlags.autoBootstrapProjectFromCwd,
      Option.fromUndefinedOr(env.autoBootstrapProjectFromCwd),
    ),
    () => mode === "web",
  );
  const logWebSocketEvents = Option.getOrElse(
    resolveOptionPrecedence(
      normalizedFlags.logWebSocketEvents,
      Option.fromUndefinedOr(env.logWebSocketEvents),
      Option.fromUndefinedOr(file.logWebSocketEvents),
    ),
    () => Boolean(devUrl),
  );
  const tailscaleServeEnabled = Option.getOrElse(
    resolveOptionPrecedence(
      normalizedFlags.tailscaleServeEnabled,
      Option.fromUndefinedOr(env.tailscaleServeEnabled),
      Option.fromUndefinedOr(bootstrap?.tailscaleServeEnabled),
      Option.fromUndefinedOr(file.tailscaleServeEnabled),
    ),
    () => false,
  );
  const tailscaleServePort = Option.getOrElse(
    resolveOptionPrecedence(
      normalizedFlags.tailscaleServePort,
      Option.fromUndefinedOr(env.tailscaleServePort),
      Option.fromUndefinedOr(bootstrap?.tailscaleServePort),
      Option.fromUndefinedOr(file.tailscaleServePort),
    ),
    () => 443,
  );
  const staticDir = devUrl ? undefined : yield* ServerConfig.resolveStaticDir();
  const explicitHost = resolveOptionPrecedence(
    normalizedFlags.host,
    Option.fromUndefinedOr(env.host),
    Option.fromUndefinedOr(bootstrap?.host),
    Option.fromUndefinedOr(file.host),
  ).pipe(
    Option.map((host) => {
      if (isWildcardHost(host)) return normalizeHostname(host);
      // `localhost` resolves to either loopback family, and another OS account can hold this
      // port on the other one. Bind and announce one address so pairing URLs reach this server.
      return normalizeHostname(host) === "localhost" ? "127.0.0.1" : host;
    }),
  );
  // Private networks only, so clients learn a LAN address and prefer it over
  // T3 Connect. `t3 service install` writes T3CODE_LAN=false for a new
  // service; one installed before T3CODE_LAN existed keeps listening.
  const lan = resolveOptionPrecedence(normalizedFlags.lan, Option.fromUndefinedOr(env.lan));
  const privateNetworkOnly =
    Option.isNone(explicitHost) &&
    mode === "web" &&
    (Option.isSome(lan)
      ? lan.value
      : yield* resolveServiceLauncherMode().pipe(
          Effect.map((launcher) => launcher.managed),
          Effect.orElseSucceed(() => false),
        ));
  const host = Option.getOrElse(explicitHost, () =>
    privateNetworkOnly ? "0.0.0.0" : mode === "desktop" ? "127.0.0.1" : undefined,
  );
  const port = yield* Option.match(
    resolveOptionPrecedence(
      normalizedFlags.port,
      Option.fromUndefinedOr(env.port),
      Option.fromUndefinedOr(bootstrap?.port),
      Option.fromUndefinedOr(file.port),
    ),
    {
      onSome: (value) => Effect.succeed(value),
      onNone: () => {
        if (mode === "desktop") {
          return Effect.succeed(ServerConfig.DEFAULT_PORT);
        }
        return selectAutomaticPort(ServerConfig.DEFAULT_PORT, host);
      },
    },
  );
  const logLevel = Option.getOrElse(cliLogLevel, () => env.logLevel ?? file.logLevel ?? "Info");

  const otel = yield* OtelEnvironment.load;

  const exportIntervalMs =
    env.otlpExportIntervalMs ?? file.otlpExportIntervalMs ?? DEFAULT_SIGNAL_EXPORT.exportIntervalMs;

  const signalExport: SignalExport = {
    protocol: env.otlpProtocol ?? DEFAULT_SIGNAL_EXPORT.protocol,
    headers: env.otlpHeaders,
    exportIntervalMs,
  };
  // A URL from the server config file exports only with the file's own
  // protocol and headers, never with credentials meant for another collector.
  const fileExport: SignalExport = {
    protocol: file.otlpProtocol ?? DEFAULT_SIGNAL_EXPORT.protocol,
    headers: file.otlpHeaders,
    exportIntervalMs,
  };
  const fileEndpoint = (url: string | undefined) =>
    url === undefined ? undefined : { url, export: fileExport };
  const traces = OtelEnvironment.resolveSignalEndpoint(
    otel,
    "traces",
    { url: env.otlpTracesUrl, export: signalExport },
    {
      bootstrapUrl: bootstrap?.otlpTracesUrl,
      configEndpoint: fileEndpoint(file.otlpTracesUrl),
      settingsUrl: persistedObservabilitySettings.otlpTracesUrl,
    },
  );
  const metrics = OtelEnvironment.resolveSignalEndpoint(
    otel,
    "metrics",
    { url: env.otlpMetricsUrl, export: signalExport },
    {
      bootstrapUrl: bootstrap?.otlpMetricsUrl,
      configEndpoint: fileEndpoint(file.otlpMetricsUrl),
      settingsUrl: persistedObservabilitySettings.otlpMetricsUrl,
    },
  );
  const logs = OtelEnvironment.resolveSignalEndpoint(
    otel,
    "logs",
    { url: env.otlpLogsUrl, export: signalExport },
    {
      bootstrapUrl: bootstrap?.otlpLogsUrl,
      configEndpoint: fileEndpoint(file.otlpLogsUrl),
      settingsUrl: persistedObservabilitySettings.otlpLogsUrl,
    },
  );

  const config: ServerConfig.ServerConfig["Service"] = {
    logLevel,
    traceMinLevel: env.traceMinLevel ?? file.traceMinLevel ?? "Info",
    traceTimingEnabled: env.traceTimingEnabled ?? file.traceTimingEnabled ?? true,
    traceBatchWindowMs: env.traceBatchWindowMs ?? file.traceBatchWindowMs ?? 1_000,
    traceMaxBytes: env.traceMaxBytes ?? file.traceMaxBytes ?? 10 * 1024 * 1024,
    traceMaxFiles: env.traceMaxFiles ?? file.traceMaxFiles ?? DEFAULT_TRACE_MAX_FILES,
    otlpTracesUrl: traces?.url,
    otlpMetricsUrl: metrics?.url,
    otlpLogsUrl: logs?.url,
    otlpTracesExport: traces?.export ?? signalExport,
    otlpMetricsExport: metrics?.export ?? signalExport,
    otlpLogsExport: logs?.export ?? signalExport,
    ...(traces !== undefined ? { otlpTracesSource: traces.source } : {}),
    ...(traces?.variable !== undefined ? { otlpTracesVariable: traces.variable } : {}),
    ...(metrics !== undefined ? { otlpMetricsSource: metrics.source } : {}),
    ...(metrics?.variable !== undefined ? { otlpMetricsVariable: metrics.variable } : {}),
    ...(logs !== undefined ? { otlpLogsSource: logs.source } : {}),
    ...(logs?.variable !== undefined ? { otlpLogsVariable: logs.variable } : {}),
    otelEnvironment: otel,
    mode,
    port,
    cwd,
    baseDir,
    ...derivedPaths,
    serverTracePath,
    host,
    ...(privateNetworkOnly ? { privateNetworkOnly } : {}),
    staticDir,
    devUrl,
    ...(devAuthToken === undefined ? {} : { devAuthToken }),
    devAllowedOrigins: env.devAllowedOrigins,
    noBrowser,
    startupPresentation,
    desktopBootstrapToken,
    ...(desktopBootstrapSecret === undefined ? {} : { desktopBootstrapSecret }),
    ...(desktopReadinessSecret === undefined ? {} : { desktopReadinessSecret }),
    ...(shellEnvironmentPrepared === undefined ? {} : { shellEnvironmentPrepared }),
    managedAccessToken,
    environmentIdOverride,
    ...(fleetManifestPath === undefined ? {} : { fleetManifestPath }),
    ...(managedPeerLinksPath === undefined ? {} : { managedPeerLinksPath }),
    desktopTelemetryFd,
    desktopTelemetryControlFd,
    ...(desktopAppUpdate === undefined ? {} : { desktopAppUpdate }),
    desktopBrowserFd,
    desktopBrowserControlFd,
    resourceMonitorPath,
    ...(managedSettingsPath === undefined ? {} : { managedSettingsPath }),
    ...(managedKeybindingsPath === undefined ? {} : { managedKeybindingsPath }),
    autoBootstrapProjectFromCwd,
    logWebSocketEvents,
    tailscaleServeEnabled,
    tailscaleServePort,
    serverConfigFile: { path: serverConfigFile.path, unknownKeys: serverConfigFile.unknownKeys },
    ...(sharedSettingsPath === undefined ? {} : { sharedSettingsPath }),
    ...(storage.shadowedLegacyStateDir === undefined
      ? {}
      : { shadowedLegacyStateDir: storage.shadowedLegacyStateDir }),
  };

  return config;
});

export const resolveCliAuthConfig = (
  flags: CliAuthLocationFlags,
  cliLogLevel: Option.Option<LogLevel.LogLevel>,
  options?: { readonly quietLogs?: boolean; readonly prepareDirectories?: boolean },
) => {
  const resolved = resolveServerConfig(
    {
      mode: Option.none(),
      port: Option.none(),
      host: Option.none(),
      baseDir: flags.baseDir,
      storageLayout: flags.storageLayout ?? Option.none(),
      serverConfigDir: flags.serverConfigDir ?? Option.none(),
      serverDataDir: flags.serverDataDir ?? Option.none(),
      serverCacheDir: flags.serverCacheDir ?? Option.none(),
      serverConfigFile: flags.serverConfigFile ?? Option.none(),
      cwd: Option.none(),
      devUrl: flags.devUrl ?? Option.none(),
      noBrowser: Option.none(),
      bootstrapFd: Option.none(),
      autoBootstrapProjectFromCwd: Option.none(),
      logWebSocketEvents: Option.none(),
      tailscaleServeEnabled: Option.none(),
      tailscaleServePort: Option.none(),
      sharedSettingsFile: flags.sharedSettingsFile ?? Option.none(),
      lan: Option.none(),
    },
    cliLogLevel,
    { ...options, intent: "manage-auth" },
  );
  // Logs go to stdout, where --json and --token-only print, and resolving can
  // log, for example when it sweeps abandoned attachment uploads.
  return options?.quietLogs === true
    ? resolved.pipe(Effect.provideService(References.MinimumLogLevel, "Error"))
    : resolved;
};

/**
 * Paths for the install commands (service, update, uninstall). They come from
 * the storage layout alone so they agree with the service they manage, which
 * runs without the location overrides whatever the invoking shell sets.
 * Creates nothing on disk.
 */
export const resolveInstallLocations = Effect.fn(function* (flags: {
  readonly baseDir: Option.Option<string>;
  readonly storageLayout?: Option.Option<CliStorageLayout>;
}) {
  const { baseDir, derivedPaths, storage } = yield* resolveServerLocations(flags, {
    devUrl: undefined,
    ignoreLocationOverrides: true,
  });
  return { ...derivedPaths, baseDir, storage };
});

const DurationShorthandPattern = /^(?<value>\d+)(?<unit>ms|s|m|h|d|w)$/i;

const parseDurationInput = (value: string): Duration.Duration | null => {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  const shorthand = DurationShorthandPattern.exec(trimmed);
  const normalizedInput = shorthand?.groups
    ? (() => {
        const amountText = shorthand.groups.value;
        const unitText = shorthand.groups.unit;
        if (typeof amountText !== "string" || typeof unitText !== "string") {
          return null;
        }

        const amount = Number.parseInt(amountText, 10);
        if (!Number.isFinite(amount)) return null;

        switch (unitText.toLowerCase()) {
          case "ms":
            return `${amount} millis`;
          case "s":
            return `${amount} seconds`;
          case "m":
            return `${amount} minutes`;
          case "h":
            return `${amount} hours`;
          case "d":
            return `${amount} days`;
          case "w":
            return `${amount} weeks`;
          default:
            return null;
        }
      })()
    : (trimmed as Duration.Input);

  if (normalizedInput === null) return null;

  const decoded = Duration.fromInput(normalizedInput as Duration.Input);
  return Option.isSome(decoded) ? decoded.value : null;
};

export const DurationFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Duration,
    SchemaTransformation.transformEffect({
      decode: (value) => {
        const duration = parseDurationInput(value);
        if (duration !== null) {
          return Effect.succeed(duration);
        }
        return Effect.fail(
          new SchemaIssue.InvalidValue({
            message: "Invalid duration. Use values like 5m, 1h, 30d, or 15 minutes.",
          }),
        );
      },
      encode: (duration) => Effect.succeed(Duration.format(duration)),
    }),
  ),
);
