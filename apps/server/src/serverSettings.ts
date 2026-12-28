import type { McpServerName, McpServerProjectOverride } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { EasDeviceHostConfig } from "@t3tools/contracts/device";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectScript } from "@t3tools/contracts/project";
import {
  ProviderInstanceConfig,
  type ProviderInstanceMutation,
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_WORKTREE_PATH_TEMPLATE,
  keepUnknownOverrideKeys,
  ManagedSettingWriteError,
  type ManagedSettingPaths,
  ProjectSettingsOverrides,
  resolveProviderInstanceEnabled,
  ResponseStreamingMode,
  ServerSettings,
  ServerSettingsError,
  globalIdleCompaction,
  withIdleCompaction,
  type ServerSettingsPatch,
  UsageLimitSourceConfig,
} from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { redactConfiguredUrl } from "@t3tools/shared/httpObservability";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import * as ServerConfig from "./config.ts";
import { type DeepPartial, deepMerge } from "@t3tools/shared/Struct";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import {
  applyServerSettingsPatch,
  setProjectMcpServer,
  deriveLegacyProjectOverrides,
  fallbackTextGenerationModelSelection,
  isModelSelectionProviderEnabled,
} from "@t3tools/shared/serverSettings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { secretProviderDefinitions } from "./secrets/secretProviderDefinitions.ts";
import { watchDirectoryReplacements } from "./watchDirectoryReplacements.ts";
import {
  readSecretFieldValues,
  sourceControlHostSecretName,
} from "./sourceControl/sourceControlHostSecrets.ts";
import {
  forgetMissingMcpServerSecrets,
  materializeMcpServerSecrets,
  mcpServerSecretNames,
  planMcpServerSecrets,
  redactMcpServerSecrets,
} from "./mcpServerSecrets.ts";

import {
  mapSettingsSecrets,
  mapSettingsSecretValues,
  withoutRemovedSecretProviderReferences,
  withoutRedirectedSecrets,
  SECRET_REDACTED,
  type SettingsSecret,
} from "./settingsSecrets.ts";

export {
  resolveReviewGuideModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@t3tools/shared/serverSettings";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);
const encodeServerSettingsDocument = Schema.encodeUnknownEffect(ServerSettings);
const encodeSettingsDocumentJson = Schema.encodeEffect(
  fromJsonStringPretty(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Conflicting flags resolve to false to preserve user disables.
const normalizeProviderInstances = (settings: ServerSettings): ServerSettings => {
  let changed = false;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    const config = instance.config;
    // Leave malformed flags for driver schema validation rather than silently repairing them.
    if (
      config === null ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      typeof (config as { readonly enabled?: unknown }).enabled !== "boolean"
    ) {
      providerInstances[instanceId] = instance;
      continue;
    }
    const { enabled: configEnabled, ...restConfig } = config as Record<string, unknown> & {
      readonly enabled: boolean;
    };
    const resolved =
      instance.enabled === false || configEnabled === false
        ? false
        : (instance.enabled ?? configEnabled);
    changed = true;
    providerInstances[instanceId] = {
      ...instance,
      enabled: resolved,
      config: restConfig,
    } satisfies ProviderInstanceConfig;
  }
  if (!changed) {
    return settings;
  }
  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
  };
};

// Older builds named these providers "Cursor" and "Grok". The flag is saved with the next write,
// so the rename happens once and users can pick those names again.
function migrateProviderDisplayNames(settings: ServerSettings): ServerSettings {
  if (settings.providerDisplayNamesMigrated) return settings;
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId,
      (instance.driver === "cursor" && instance.displayName === "Cursor") ||
      (instance.driver === "grok" && instance.displayName === "Grok")
        ? {
            ...instance,
            displayName: PROVIDER_DISPLAY_NAMES[instance.driver] ?? instance.displayName,
          }
        : instance,
    ]),
  );
  return { ...settings, providerInstances, providerDisplayNamesMigrated: true };
}

const normalizeServerSettings = (
  settings: ServerSettings,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  encodeServerSettings(settings).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map(normalizeProviderInstances),
    Effect.map((next) => withIdleCompaction(next, globalIdleCompaction(next))),
    Effect.map((next) => ({ ...next, ...deriveLegacyProjectOverrides(next) })),
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath: "<memory>",
          operation: "normalize",
          cause,
        }),
    ),
  );

export interface SettingsClient {
  readonly secretReferences: boolean;
  readonly httpUsageLimitSources?: boolean;
}

export function redactServerSettingsForClient(
  settings: ServerSettings,
  client: SettingsClient,
): ServerSettings {
  const redacted = mapSettingsSecrets(settings, (secret) =>
    secret.sensitive
      ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
      : { value: secret.value, redacted: false },
  );
  // Older clients decode secret fields as strings and fail on a reference, so they see a saved secret.
  const shaped = client.secretReferences
    ? redacted
    : mapSettingsSecretValues(redacted, (value) =>
        isSecretReference(value) ? SECRET_REDACTED : value,
      );
  return redactMcpServerSecrets({
    ...shaped,
    observability: mapObservabilityUrls(shaped.observability, redactConfiguredUrl),
    secretProviders: withoutUnknownSecretProviderConfigs(shaped),
    // Older clients decode only "cliproxy" sources and reject the whole settings payload otherwise.
    usageLimitSources: client.httpUsageLimitSources
      ? shaped.usageLimitSources
      : Object.fromEntries(
          Object.entries(shaped.usageLimitSources).filter(
            ([, source]) => source.kind === "cliproxy",
          ),
        ),
  });
}

const mapObservabilityUrls = (
  observability: ServerSettings["observability"],
  f: (url: string, key: keyof ServerSettings["observability"]) => string,
): ServerSettings["observability"] => ({
  otlpTracesUrl: f(observability.otlpTracesUrl, "otlpTracesUrl"),
  otlpMetricsUrl: f(observability.otlpMetricsUrl, "otlpMetricsUrl"),
  otlpLogsUrl: f(observability.otlpLogsUrl, "otlpLogsUrl"),
});

/** A client shown a saved OTLP URL redacted can send that form back; it keeps the saved URL. */
function withEchoedObservabilityUrls(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  return {
    ...next,
    observability: mapObservabilityUrls(next.observability, (url, key) => {
      const saved = current.observability[key];
      return url !== saved && url === redactConfiguredUrl(saved) ? saved : url;
    }),
  };
}

/** A client shown a reference as a saved secret sends that marker back; it keeps the reference. */
function withEchoedSecretReferences(current: ServerSettings, next: ServerSettings): ServerSettings {
  const references = new Map<string, SecretReference>();
  mapSettingsSecretValues(current, (value, secretName) => {
    if (isSecretReference(value)) references.set(secretName, value);
    return value;
  });
  if (references.size === 0) return next;
  return mapSettingsSecretValues(next, (value, secretName) =>
    value === SECRET_REDACTED ? (references.get(secretName) ?? value) : value,
  );
}

// A newer kind's config may hold credentials this build cannot recognize, so it never leaves the server.
function withoutUnknownSecretProviderConfigs(
  settings: ServerSettings,
): ServerSettings["secretProviders"] {
  return Object.fromEntries(
    Object.entries(settings.secretProviders).map(([id, entry]) => {
      if (secretProviderConfigGuards.has(entry.kind)) return [id, entry];
      const { config: _config, ...envelope } = entry;
      return [id, envelope];
    }),
  ) as ServerSettings["secretProviders"];
}

export function applyProviderInstanceMutation(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
): ServerSettings {
  const providerInstances = { ...settings.providerInstances };
  if (mutation.operation === "upsert" || mutation.operation === "create") {
    providerInstances[mutation.instanceId] = mutation.instance;
    return { ...settings, providerInstances };
  }
  const driver = providerInstances[mutation.instanceId]?.driver;
  delete providerInstances[mutation.instanceId];
  // Resetting a built-in default keeps its per-project switches; a custom id may be reused.
  if (driver === undefined || mutation.instanceId === defaultInstanceIdForDriver(driver)) {
    return { ...settings, providerInstances };
  }
  // A new instance given the same id must not inherit anything that named the removed one.
  const names = (selection: ModelSelection | null | undefined) =>
    selection?.instanceId === mutation.instanceId;
  const projectSettingsOverrides = { ...settings.projectSettingsOverrides };
  for (const [projectId, entry] of Object.entries(settings.projectSettingsOverrides)) {
    if (entry === undefined) continue;
    const next = { ...entry };
    if (next.providerInstances?.[mutation.instanceId] !== undefined) {
      const { [mutation.instanceId]: _removed, ...others } = next.providerInstances;
      next.providerInstances = others;
    }
    for (const key of PROJECT_MODEL_SELECTION_KEYS) {
      if (names(next[key])) delete next[key];
    }
    projectSettingsOverrides[ProjectId.make(projectId)] = next;
  }
  const { [mutation.instanceId]: _preferences, ...providerModelPreferences } =
    settings.providerModelPreferences ?? {};
  const cleared = Object.fromEntries(
    NULLABLE_MODEL_SELECTION_KEYS.flatMap((key) => (names(settings[key]) ? [[key, null]] : [])),
  );
  return {
    ...settings,
    ...cleared,
    providerInstances,
    projectSettingsOverrides,
    favorites:
      settings.favorites?.filter((favorite) => favorite.provider !== mutation.instanceId) ?? null,
    providerModelPreferences:
      settings.providerModelPreferences === null ? null : providerModelPreferences,
    textGenerationModelSelection: names(settings.textGenerationModelSelection)
      ? DEFAULT_SERVER_SETTINGS.textGenerationModelSelection
      : settings.textGenerationModelSelection,
  };
}

const NULLABLE_MODEL_SELECTION_KEYS = [
  "defaultModelSelection",
  "fallbackModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "speechPostProcessingModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

const PROJECT_MODEL_SELECTION_KEYS = [
  "defaultModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
] as const satisfies ReadonlyArray<keyof ProjectSettingsOverrides>;

const secretProviderConfigGuards = new Map(
  secretProviderDefinitions.definitions.map((definition) => [
    definition.kind as string,
    Schema.is(definition.configSchema),
  ]),
);

// Rejects a kind this server has not loaded rather than storing a config it cannot check.
function ensureSecretProviderWritesAllowed(
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  for (const [id, entry] of Object.entries(patch.secretProviders ?? {})) {
    if (entry === null) continue;
    const isConfig = secretProviderConfigGuards.get(entry.kind);
    const problem =
      isConfig === undefined
        ? `Unsupported secret provider kind: ${entry.kind}.`
        : isConfig(entry.config)
          ? undefined
          : `Invalid ${entry.kind} config for secret provider ${id}.`;
    if (problem !== undefined) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-secret-provider",
          cause: new Error(problem),
        }),
      );
    }
  }
  return Effect.void;
}

function ensureProviderInstanceMutationAllowed(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (
    mutation.operation === "create" &&
    Object.hasOwn(settings.providerInstances, mutation.instanceId)
  ) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "create-provider-instance",
        providerInstanceId: mutation.instanceId,
      }),
    );
  }
  return Effect.void;
}

/** Applies an updater to one project's overrides without replacing concurrent changes. */
function applyProjectSettingsOverridesUpdate(
  settings: ServerSettings,
  projectId: ProjectId,
  update: (current: ProjectSettingsOverrides | undefined) => ProjectSettingsOverrides,
): ServerSettings {
  return {
    ...settings,
    projectSettingsOverrides: {
      ...settings.projectSettingsOverrides,
      [projectId]: update(settings.projectSettingsOverrides[projectId]),
    },
  };
}

export class ServerSettingsService extends Context.Service<
  ServerSettingsService,
  {
    readonly start: Effect.Effect<void, ServerSettingsError>;

    readonly ready: Effect.Effect<void, ServerSettingsError>;

    /** The administrator's policy as clients see it; absent when unmanaged. */
    readonly managedPolicy?: ManagedPolicySummary | undefined;

    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;

    readonly managedSettingPaths: Effect.Effect<ManagedSettingPaths, ServerSettingsError>;

    readonly updateSettings: (
      patch: ServerSettingsPatch,
      guard?: (current: ServerSettings) => boolean,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError>;

    readonly updateProviderInstance: (
      mutation: ProviderInstanceMutation,
      patch?: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError>;

    /** One MCP server in a project's overrides, set on the latest settings so no other change is lost. */
    readonly updateProjectMcpServer: (
      projectId: ProjectId,
      name: McpServerName,
      server: McpServerProjectOverride | null,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError>;

    /** Updates one project's overrides on the latest settings so no other change is lost. */
    readonly updateProjectSettingsOverrides: (
      projectId: ProjectId,
      update: (current: ProjectSettingsOverrides | undefined) => ProjectSettingsOverrides,
      patch?: ProjectSettingsOverrides,
    ) => Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError>;

    readonly withSettingsSnapshot: <A, E, R>(
      use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ServerSettingsError, R>;

    readonly streamChanges: Stream.Stream<ServerSettings>;

    /** Subscribe before reading a snapshot to retain changes before lazy stream startup. */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("t3/serverSettings/ServerSettingsService") {
  static readonly layerTest = (
    overrides: DeepPartial<ServerSettings> = {},
    managedPolicy?: ManagedPolicySummary,
  ) => layerTest(overrides, managedPolicy);
}

const makeTest = Effect.fn("serverSettings.makeTest")(function* (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) {
  const { automaticGitFetchInterval, providerHealthRefreshInterval, ...overridesForMerge } =
    overrides;
  const merged = deepMerge(DEFAULT_SERVER_SETTINGS, overridesForMerge);
  const initialSettings = yield* normalizeServerSettings({
    ...merged,
    ...(automaticGitFetchInterval !== undefined
      ? { automaticGitFetchInterval: automaticGitFetchInterval as Duration.Duration }
      : {}),
    ...(providerHealthRefreshInterval !== undefined
      ? { providerHealthRefreshInterval: providerHealthRefreshInterval as Duration.Duration }
      : {}),
  });
  const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const writeSemaphore = yield* Semaphore.make(1);
  const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(resolveTextGenerationProvider));

  const updateTestSettings = (
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
    guard?: (current: ServerSettings) => boolean,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(currentSettingsRef);
        if (guard && !guard(current)) return resolveTextGenerationProvider(current);
        return yield* update(current).pipe(
          Effect.flatMap(normalizeServerSettings),
          Effect.tap((nextSettings) => Ref.set(currentSettingsRef, nextSettings)),
          Effect.map(resolveTextGenerationProvider),
          Effect.tap((resolved) => PubSub.publish(changesPubSub, resolved)),
        );
      }),
    );

  return {
    managedPolicy,
    start: Effect.void,
    ready: Effect.void,
    getSettings,
    managedSettingPaths: Effect.succeed([]),
    updateSettings: (patch, guard) =>
      updateTestSettings(
        (currentSettings) => Effect.succeed(applyServerSettingsPatch(currentSettings, patch)),
        guard,
      ),
    updateProviderInstance: (mutation, patch = {}) =>
      updateTestSettings((currentSettings) =>
        Effect.gen(function* () {
          yield* ensureProviderInstanceMutationAllowed(currentSettings, mutation, "test settings");
          const patched = applyServerSettingsPatch(currentSettings, patch);
          return applyProviderInstanceMutation(patched, mutation);
        }),
      ),
    updateProjectMcpServer: (projectId, name, server) =>
      updateTestSettings((currentSettings) =>
        Effect.succeed(setProjectMcpServer(currentSettings, projectId, name, server)),
      ),
    updateProjectSettingsOverrides: (projectId, update) =>
      updateTestSettings((currentSettings) =>
        Effect.succeed(applyProjectSettingsOverridesUpdate(currentSettings, projectId, update)),
      ),
    withSettingsSnapshot: (use) =>
      writeSemaphore.withPermits(1)(getSettings.pipe(Effect.flatMap(use))),
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies ServerSettingsService["Service"];
});

/** The configured worktree path template; falls back to the default when settings cannot be read. */
export const readWorktreePathTemplate = (serverSettings: ServerSettingsService["Service"]) =>
  serverSettings.getSettings.pipe(
    Effect.flatMap((settings) =>
      HostProcess.HomeDirectory.pipe(
        Effect.map((home) => expandHomePath(settings.worktreePathTemplate, home)),
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Failed to read worktree path template; using the default", {
        cause,
      }).pipe(Effect.as(DEFAULT_WORKTREE_PATH_TEMPLATE)),
    ),
  );

/** Test settings; `managedPolicy` only tells consumers a policy applies, it does not lock values. */
export const layerTest = (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) => Layer.effect(ServerSettingsService, makeTest(overrides, managedPolicy));

// Accept retired token delivery only on load so one old value cannot reset all settings.
const PersistedResponseStreamingMode = Schema.Union([
  ResponseStreamingMode,
  Schema.Literal("token"),
]).pipe(
  Schema.decodeTo(
    ResponseStreamingMode,
    SchemaTransformation.transform({
      decode: (mode) => (mode === "token" ? "paragraph" : mode),
      encode: (mode) => mode,
    }),
  ),
);
const PersistedServerSettings = Schema.Struct({
  ...ServerSettings.fields,
  responseStreamingMode: PersistedResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("paragraph" as const)),
  ),
  projectSettingsOverrides: Schema.Record(
    ProjectId,
    keepUnknownOverrideKeys(
      Schema.Struct({
        ...ProjectSettingsOverrides.fields,
        responseStreamingMode: Schema.optionalKey(PersistedResponseStreamingMode),
      }),
    ),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
const decodePersistedServerSettingsExit = Schema.decodeUnknownExit(PersistedServerSettings);
const decodeProviderInstanceIdExit = Schema.decodeUnknownExit(ProviderInstanceId);
// Parse first and decode second, so a managed policy can fill its defaults in between.
const decodeSettingsDocumentExit = Schema.decodeUnknownExit(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

interface SharedSettings {
  readonly document: SettingsDocument;
  readonly baseline: ServerSettings;
  readonly status: "loaded" | "missing" | "unusable";
}

const warnDuplicateSecretHosts = (path: string, duplicates: number) =>
  duplicates === 0
    ? Effect.void
    : Effect.logWarning("a settings file names one secret host more than once; the last wins", {
        path,
        duplicates,
      });

/** Read on every load like settings.json. */
const loadSharedSettings = Effect.fn("serverSettings.loadSharedSettings")(function* (
  fs: FileSystem.FileSystem,
  sharedSettingsPath: string | undefined,
  managed: ManagedPolicy.ManagedPolicy["Service"]["settings"],
) {
  // An unusable shared file is ignored the way an unusable settings.json is.
  const unusableSharedSettings = (cause: unknown) =>
    Effect.logWarning("failed to read the shared settings file, ignoring it", {
      path: sharedSettingsPath,
      cause,
    }).pipe(
      Effect.as<SharedSettings>({
        // It may hold an opt-out we can no longer read; never resume threads on a guess.
        document: { continueThreadsAfterServerUpdate: false },
        baseline: { ...managed.defaults, continueThreadsAfterServerUpdate: false },
        status: "unusable",
      }),
    );

  if (sharedSettingsPath === undefined) return undefined;
  if (!(yield* fs.exists(sharedSettingsPath).pipe(Effect.orElseSucceed(() => false)))) {
    yield* Effect.logWarning("shared settings file not found, ignoring it", {
      path: sharedSettingsPath,
    });
    return { document: {}, baseline: managed.defaults, status: "missing" } as const;
  }
  const contents = yield* Effect.exit(fs.readFileString(sharedSettingsPath));
  if (Exit.isFailure(contents)) return yield* unusableSharedSettings(contents.cause);
  const parsed = decodeSettingsDocumentExit(contents.value);
  if (Exit.isFailure(parsed)) return yield* unusableSharedSettings(Cause.pretty(parsed.cause));
  // Migration markers record this machine's history, not a preference.
  const {
    projectSettingsFolded: _folded,
    providerDisplayNamesMigrated: _displayNamesMigrated,
    ...raw
  } = parsed.value;
  const { document, duplicates } = canonicalizeSecretFields(raw);
  yield* warnDuplicateSecretHosts(sharedSettingsPath, duplicates);
  const decoded = decodePersistedServerSettingsExit(managed.withDefaults(document));
  if (Exit.isFailure(decoded)) return yield* unusableSharedSettings(Cause.pretty(decoded.cause));
  const baseline = yield* Effect.exit(normalizeServerSettings(decoded.value));
  if (Exit.isFailure(baseline)) return yield* unusableSharedSettings(baseline.cause);
  return { document, baseline: baseline.value, status: "loaded" } as const;
});

/**
 * The settings on disk with the managed policy laid over them, read without the service: no
 * database, no write, no legacy migration. Only a missing file is a first run and reads as the
 * baseline (shared settings if present, otherwise managed defaults). A file that exists but cannot
 * be read or decoded may hold an opt-out, so it reads with opt-in behaviour off.
 */
export const readServerSettingsFromDisk = Effect.gen(function* () {
  const { settingsPath, sharedSettingsPath, managedSettingsPath } =
    yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const { settings: managed } = yield* ManagedPolicy.ManagedPolicy;
  const shared = yield* loadSharedSettings(fs, sharedSettingsPath, managed);
  const baseline = shared?.baseline ?? managed.defaults;
  const settings = yield* fs.readFileString(settingsPath).pipe(
    Effect.map((raw) => decodeSettingsFile(raw, managed, shared).settings),
    Effect.catch((error) =>
      Effect.succeed(
        error.reason._tag === "NotFound" ? baseline : unreadableSettings(baseline),
      ),
    ),
  );
  const { loadManagedLayer, settingsStateFor } = makeManagedSettingsReader(
    fs,
    settingsPath,
    managedSettingsPath,
  );
  const state = yield* settingsStateFor(
    { baseline, keepLocalKeys: false },
    settings,
    yield* loadManagedLayer,
  );
  return managed.applyLocks(state.effective);
}).pipe(Effect.withSpan("ServerSettings.readServerSettingsFromDisk"));

type ServerSettingsFileReport =
  | { readonly _tag: "Unreadable"; readonly settingsPath: string; readonly reason: string }
  | { readonly _tag: "Rejected"; readonly settingsPath: string; readonly reason: string }
  | {
      readonly _tag: "SkippedProviderInstances";
      readonly settingsPath: string;
      readonly skippedProviderInstanceIds: ReadonlyArray<string>;
    };

/** Report read errors, rejected settings and skipped provider instances. A missing file is normal. */
export const readServerSettingsFileReport = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const { settings: managed } = yield* ManagedPolicy.ManagedPolicy;
  const raw = yield* Effect.result(fs.readFileString(settingsPath));
  if (raw._tag === "Failure") {
    const reason = raw.failure.reason._tag;
    if (reason === "NotFound") return Option.none<ServerSettingsFileReport>();
    return Option.some<ServerSettingsFileReport>({ _tag: "Unreadable", settingsPath, reason });
  }
  const { failure, skippedProviderInstances } = decodeSettingsFile(raw.success, managed);
  if (failure !== undefined) {
    const squashed = Cause.squash(failure);
    return Option.some<ServerSettingsFileReport>({
      _tag: "Rejected",
      settingsPath,
      reason: squashed instanceof Error ? squashed.message : String(squashed),
    });
  }
  if (skippedProviderInstances.ids.length > 0) {
    return Option.some<ServerSettingsFileReport>({
      _tag: "SkippedProviderInstances",
      settingsPath,
      skippedProviderInstanceIds: skippedProviderInstances.ids,
    });
  }
  return Option.none<ServerSettingsFileReport>();
}).pipe(Effect.withSpan("ServerSettings.readServerSettingsFileReport"));
const LegacyProviderSettingsJson = fromLenientJson(
  Schema.Struct({
    providers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    bitbucket: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    github: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decodeLegacyProviderSettingsJsonExit = Schema.decodeUnknownExit(LegacyProviderSettingsJson);

/**
 * An MCP server written the way other agents' configs and server docs write one, as
 * `{command, args, env}` or `{url, headers, oauth}`, read as T3's shape. Headers (often a login)
 * and the OAuth client secret read as sensitive: clients see them redacted, and saving the
 * redacted entry moves the value to the secret store.
 */
function readMcpServerSnippet(entry: unknown): unknown {
  if (!Predicate.isObject(entry) || "transport" in entry) return entry;
  const variables = (values: unknown, sensitive?: true) =>
    Predicate.isObject(values)
      ? Object.entries(values).map(([name, value]) => ({
          name,
          value,
          ...(sensitive && { sensitive }),
        }))
      : values;
  // Other agents' configs write `disabled`; an explicit `enabled` still wins.
  const enabled =
    "enabled" in entry
      ? { enabled: entry.enabled }
      : entry.disabled === true
        ? { enabled: false }
        : {};
  if (typeof entry.command === "string") {
    const { args, env } = entry;
    const transport = { type: "stdio", command: entry.command, args, env: variables(env) };
    return { ...enabled, transport: withoutUndefined(transport) };
  }
  // Google's docs and some editors write `serverUrl`.
  const url = typeof entry.url === "string" ? entry.url : entry.serverUrl;
  if (typeof url === "string") {
    const { oauth } = entry;
    const transport = {
      type: "http",
      url,
      headers: variables(entry.headers, true),
      oauth:
        Predicate.isObject(oauth) && typeof oauth.clientSecret === "string"
          ? { ...oauth, clientSecret: { value: oauth.clientSecret, sensitive: true } }
          : oauth,
    };
    return { ...enabled, transport: withoutUndefined(transport) };
  }
  return entry;
}

const withoutUndefined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));

function readMcpServerSnippets(file: unknown): unknown {
  if (!Predicate.isObject(file)) return file;
  const servers = (value: unknown) =>
    Predicate.isObject(value)
      ? Object.fromEntries(
          Object.entries(value).map(([name, entry]) => [name, readMcpServerSnippet(entry)]),
        )
      : value;
  const projects = file.projectSettingsOverrides;
  return withoutUndefined({
    ...file,
    mcpServers: servers(file.mcpServers),
    projectSettingsOverrides: Predicate.isObject(projects)
      ? Object.fromEntries(
          Object.entries(projects).map(([id, overrides]) => [
            id,
            Predicate.isObject(overrides) && overrides.mcpServers !== undefined
              ? { ...overrides, mcpServers: servers(overrides.mcpServers) }
              : overrides,
          ]),
        )
      : projects,
  });
}

const PROVIDER_INSTANCE_MAP_KEYS = [
  "providerInstances",
  "providerModelPreferences",
  "textGenerators",
] as const;
type ProviderInstanceMapKey = (typeof PROVIDER_INSTANCE_MAP_KEYS)[number];
type SkippedRawEntries = ReadonlyArray<readonly [string, unknown]>;

interface SkippedProviderInstances {
  readonly ids: ReadonlyArray<string>;
  readonly topLevel: ReadonlyArray<readonly [ProviderInstanceMapKey, SkippedRawEntries]>;
  readonly projectProviderInstances: ReadonlyArray<readonly [string, SkippedRawEntries]>;
}

const EMPTY_SKIPPED_PROVIDER_INSTANCES: SkippedProviderInstances = {
  ids: [],
  topLevel: [],
  projectProviderInstances: [],
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Predicate.isObject(value) && !Array.isArray(value);

function filterValidProviderInstanceKeys(
  record: unknown,
  skippedIds: Set<string>,
): { readonly value: unknown; readonly skipped: SkippedRawEntries } {
  if (!isPlainRecord(record)) return { value: record, skipped: [] };
  const kept: Array<readonly [string, unknown]> = [];
  const skipped: Array<readonly [string, unknown]> = [];
  for (const entry of Object.entries(record)) {
    if (Exit.isSuccess(decodeProviderInstanceIdExit(entry[0]))) {
      kept.push(entry);
    } else {
      skippedIds.add(entry[0]);
      skipped.push(entry);
    }
  }
  return skipped.length === 0
    ? { value: record, skipped: [] }
    : { value: Object.fromEntries(kept), skipped };
}

/** Drops invalid `ProviderInstanceId` keys so one bad entry does not discard the whole file. */
function skipInvalidProviderInstances(file: SettingsDocument): {
  readonly file: SettingsDocument;
  readonly skipped: SkippedProviderInstances;
} {
  const skippedIds = new Set<string>();
  const topLevel: Array<readonly [ProviderInstanceMapKey, SkippedRawEntries]> = [];
  const nextFile: Record<string, unknown> = { ...file };
  for (const key of PROVIDER_INSTANCE_MAP_KEYS) {
    const filtered = filterValidProviderInstanceKeys(file[key], skippedIds);
    if (filtered.skipped.length > 0) {
      nextFile[key] = filtered.value;
      topLevel.push([key, filtered.skipped]);
    }
  }
  const projectProviderInstances: Array<readonly [string, SkippedRawEntries]> = [];
  if (isPlainRecord(file.projectSettingsOverrides)) {
    const nextProjects = Object.fromEntries(
      Object.entries(file.projectSettingsOverrides).map(([projectId, overrides]) => {
        if (!isPlainRecord(overrides)) return [projectId, overrides];
        const filtered = filterValidProviderInstanceKeys(overrides.providerInstances, skippedIds);
        if (filtered.skipped.length === 0) return [projectId, overrides];
        projectProviderInstances.push([projectId, filtered.skipped]);
        return [projectId, { ...overrides, providerInstances: filtered.value }];
      }),
    );
    if (projectProviderInstances.length > 0) nextFile.projectSettingsOverrides = nextProjects;
  }
  if (skippedIds.size === 0) return { file, skipped: EMPTY_SKIPPED_PROVIDER_INSTANCES };
  return {
    file: nextFile,
    skipped: { ids: [...skippedIds], topLevel, projectProviderInstances },
  };
}

function mergeSkippedEntries(
  existing: unknown,
  skipped: SkippedRawEntries,
): Record<string, unknown> {
  const base = isPlainRecord(existing) ? existing : {};
  return Object.fromEntries([
    ...Object.entries(base),
    ...skipped.filter(([id]) => !Object.hasOwn(base, id)),
  ]);
}

/** Re-attaches skipped raw entries on write so migrations and saves do not erase them. */
function restoreSkippedProviderInstances(
  encoded: Record<string, unknown>,
  skipped: SkippedProviderInstances,
): Record<string, unknown> {
  if (skipped.ids.length === 0) return encoded;
  const next: Record<string, unknown> = { ...encoded };
  for (const [key, entries] of skipped.topLevel) {
    next[key] = mergeSkippedEntries(next[key], entries);
  }
  if (skipped.projectProviderInstances.length > 0) {
    const mergedProjects = new Map<string, unknown>(
      Object.entries(
        isPlainRecord(next.projectSettingsOverrides) ? next.projectSettingsOverrides : {},
      ),
    );
    for (const [projectId, entries] of skipped.projectProviderInstances) {
      const existing = mergedProjects.get(projectId);
      const overrides = isPlainRecord(existing) ? existing : {};
      mergedProjects.set(projectId, {
        ...overrides,
        providerInstances: mergeSkippedEntries(overrides.providerInstances, entries),
      });
    }
    next.projectSettingsOverrides = Object.fromEntries(mergedProjects);
  }
  return next;
}

/** Drivers read `config.binaryPath` only, so one written beside `driver` moves into `config`. */
function readInstanceBinaryPaths(file: unknown): unknown {
  if (!Predicate.isObject(file) || !Predicate.isObject(file.providerInstances)) return file;
  const providerInstances = Object.fromEntries(
    Object.entries(file.providerInstances).map(([id, instance]) => {
      if (!Predicate.isObject(instance) || typeof instance.binaryPath !== "string") {
        return [id, instance];
      }
      const { binaryPath, ...rest } = instance;
      const config = rest.config ?? {};
      if (!Predicate.isObject(config) || Array.isArray(config) || config.binaryPath !== undefined) {
        return [id, instance];
      }
      return [id, { ...rest, config: { ...config, binaryPath } }];
    }),
  );
  return { ...file, providerInstances };
}

/** The file may hold choices we cannot read, so opt-in behaviour stays off. */
const unreadableSettings = (baseline: ServerSettings): ServerSettings => ({
  ...baseline,
  continueThreadsAfterServerUpdate: false,
  usageHistoryRetentionDays: "unlimited",
  deleteOldToolCalls: false,
  requireConnectDeviceApproval: true,
  enablePreviewTunnel: false,
  enableAgentBrowserAccess: false,
  defaultRuntimeMode: "approval-required",
  sidebarAutoSettleAfterDays: null,
  sidebarAutoSettleOnMerge: false,
  promptSuggestionsEnabled: false,
  telemetryTier: "off",
});

/**
 * A settings file as the server reads it, over an optional shared layer: its settings, or the
 * layer's baseline when the file or its legacy fields are rejected, with the cause. Pure, so the
 * CLI reads files as the server does.
 */
function decodeSettingsFile(
  raw: string,
  managed: ManagedPolicy.ManagedPolicy["Service"]["settings"],
  shared?: { readonly document: SettingsDocument; readonly baseline: ServerSettings },
) {
  const parsed = decodeSettingsDocumentExit(raw);
  const sanitized = Exit.isFailure(parsed)
    ? parsed
    : Exit.succeed(skipInvalidProviderInstances(parsed.value));
  const local =
    shared !== undefined && Exit.isSuccess(sanitized)
      ? canonicalizeSecretFields(sanitized.value.file)
      : undefined;
  const decoded = Exit.isFailure(sanitized)
    ? sanitized
    : decodePersistedServerSettingsExit(
        managed.withDefaults(
          readInstanceBinaryPaths(
            readMcpServerSnippets(
              shared === undefined || local === undefined
                ? sanitized.value.file
                : layerSettingsDocuments(shared.document, local.document),
            ),
          ),
        ),
      );
  const legacy = decodeLegacyProviderSettingsJsonExit(raw);
  const failure = Exit.isFailure(decoded)
    ? decoded.cause
    : Exit.isFailure(legacy)
      ? legacy.cause
      : undefined;
  const settings: ServerSettings =
    Exit.isSuccess(decoded) && failure === undefined
      ? decoded.value
      : unreadableSettings(shared?.baseline ?? managed.defaults);
  return {
    settings,
    document: Exit.isSuccess(sanitized) ? sanitized.value.file : undefined,
    duplicates: local?.duplicates ?? 0,
    legacy: Exit.isSuccess(legacy) ? legacy.value : undefined,
    failure,
    skippedProviderInstances:
      failure === undefined && Exit.isSuccess(sanitized)
        ? sanitized.value.skipped
        : EMPTY_SKIPPED_PROVIDER_INSTANCES,
  };
}

const LEGACY_BITBUCKET_SECRET_NAMES: Readonly<Record<string, string>> = {
  accessToken: "bitbucket-access-token",
  apiToken: "bitbucket-api-token",
};
const legacyGitHubTokenSecretName = (host: string) =>
  `github-token-${Buffer.from(host.trim().toLowerCase(), "utf8").toString("base64url")}`;

function dropUnstoredPlaceholders(
  blob: Readonly<Record<string, unknown>>,
  unstored: ReadonlySet<string>,
  legacyName: (field: string, serverHost: string | null) => string | undefined,
): Record<string, unknown> {
  const isUnstored = (value: unknown, field: string, serverHost: string | null) => {
    if (value !== SECRET_REDACTED) return false;
    const name = legacyName(field, serverHost);
    return name !== undefined && unstored.has(name);
  };
  const next: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(blob)) {
    if (isUnstored(value, field, null)) continue;
    next[field] = isSettingsDocument(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            ([serverHost, entry]) => !isUnstored(entry, field, serverHost),
          ),
        )
      : value;
  }
  return next;
}

function migrateLegacySourceControlSettings(
  settings: ServerSettings,
  legacy: {
    readonly bitbucket?: Readonly<Record<string, unknown>> | undefined;
    readonly github?: Readonly<Record<string, unknown>> | undefined;
  },
  localKinds: ReadonlySet<string>,
  unstoredSecrets: ReadonlySet<string> = new Set(),
): {
  readonly settings: ServerSettings;
  readonly secretMoves: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  /** Host spellings the folded blobs repeated; the last of each was kept. */
  readonly duplicates: number;
} {
  const sourceControlHosts = { ...settings.sourceControlHosts };
  const secretMoves: Array<{ readonly from: string; readonly to: string }> = [];
  let duplicates = 0;
  const fold = (
    kind: string,
    blob: Readonly<Record<string, unknown>>,
    legacyName: (field: string, serverHost: string | null) => string | undefined,
  ) => {
    const shared = sourceControlHosts[kind];
    if (shared === undefined) {
      sourceControlHosts[kind] = blob;
      return;
    }
    const folded = canonicalizeSecretFields({
      sourceControlHosts: { [kind]: dropUnstoredPlaceholders(blob, unstoredSecrets, legacyName) },
    });
    duplicates += folded.duplicates;
    const hosts = folded.document.sourceControlHosts as SettingsDocument;
    sourceControlHosts[kind] = layerSettingsDocuments(shared, hosts[kind] as SettingsDocument);
  };
  if (legacy.bitbucket !== undefined && !localKinds.has("bitbucket")) {
    fold("bitbucket", legacy.bitbucket, (field, serverHost) =>
      serverHost === null ? LEGACY_BITBUCKET_SECRET_NAMES[field] : undefined,
    );
    for (const [field, from] of Object.entries(LEGACY_BITBUCKET_SECRET_NAMES)) {
      if (legacy.bitbucket[field] !== SECRET_REDACTED) continue;
      secretMoves.push({
        from,
        to: sourceControlHostSecretName({ kind: "bitbucket", field, serverHost: null }),
      });
    }
  }
  if (legacy.github !== undefined && !localKinds.has("github")) {
    fold("github", legacy.github, (field, serverHost) =>
      field === "tokens" && serverHost !== null
        ? legacyGitHubTokenSecretName(serverHost)
        : undefined,
    );
    for (const [serverHost, value] of readSecretFieldValues(legacy.github.tokens)) {
      if (serverHost === null || value !== SECRET_REDACTED) continue;
      secretMoves.push({
        from: legacyGitHubTokenSecretName(serverHost),
        to: sourceControlHostSecretName({ kind: "github", field: "tokens", serverHost }),
      });
    }
  }
  return { settings: { ...settings, sourceControlHosts }, secretMoves, duplicates };
}

const HISTORY_RESTORED_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  ["cursor", "opencode"].map((driver) => ProviderDriverKind.make(driver)),
);

function migrateLegacyProviderSettings(
  settings: ServerSettings,
  legacyProviders: Readonly<Record<string, unknown>>,
  providerHistory: ReadonlyArray<{
    readonly providerName: string;
    readonly providerInstanceId: string | null;
  }>,
  /** Instances settings.json itself configures; a shared one is replaced by the migrated slot. */
  localInstanceIds: ReadonlySet<string>,
): ServerSettings {
  const usedProviders = new Set<string>(providerHistory.map(({ providerName }) => providerName));
  const usedProviderInstances = new Set<string>(
    providerHistory.map(
      ({ providerName, providerInstanceId }) => providerInstanceId ?? providerName,
    ),
  );

  const providerInstances: Record<ProviderInstanceId, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances) as Array<
    [ProviderInstanceId, ProviderInstanceConfig]
  >) {
    providerInstances[instanceId] =
      instance.enabled === undefined &&
      HISTORY_RESTORED_DRIVERS.has(instance.driver) &&
      usedProviderInstances.has(instanceId)
        ? { ...instance, enabled: true }
        : instance;
  }

  const legacyEntries = new Map(Object.entries(legacyProviders));
  for (const driver of HISTORY_RESTORED_DRIVERS) {
    if (!legacyEntries.has(driver)) legacyEntries.set(driver, {});
  }
  for (const [kind, blob] of legacyEntries) {
    if (!isProviderDriverKind(kind) || blob === null || typeof blob !== "object") continue;
    if (Array.isArray(blob)) continue;
    const driver = kind;
    const instanceId = defaultInstanceIdForDriver(driver);
    const { enabled: rawEnabled, ...config } = blob as Record<string, unknown>;
    const explicitEnabled = typeof rawEnabled === "boolean" ? rawEnabled : undefined;
    if (localInstanceIds.has(instanceId)) {
      const existing = providerInstances[instanceId];
      // Older builds saved enabled-only default instances and still read config from the legacy blob.
      if (
        existing !== undefined &&
        existing.config === undefined &&
        existing.driver === driver &&
        Object.keys(config).length > 0
      ) {
        providerInstances[instanceId] = { ...existing, config };
      }
      continue;
    }
    // An enabled-only blob keeps an inherited entry's config, and one matching the
    // inherited state keeps the entry itself. Without a flag, the loop above already
    // enabled it if history shows use.
    const inherited = settings.providerInstances[instanceId];
    if (inherited !== undefined && Object.keys(config).length === 0) {
      if (explicitEnabled !== undefined) {
        providerInstances[instanceId] =
          explicitEnabled === resolveProviderInstanceEnabled(inherited)
            ? inherited
            : { ...inherited, enabled: explicitEnabled };
      }
      continue;
    }
    const enabled =
      explicitEnabled ??
      (HISTORY_RESTORED_DRIVERS.has(driver) && usedProviders.has(driver) ? true : undefined);
    const driverDefault = resolveProviderInstanceEnabled({ driver, config: {} });
    if (Object.keys(config).length === 0 && (enabled === undefined || enabled === driverDefault)) {
      continue;
    }
    providerInstances[instanceId] = {
      driver,
      ...(enabled === undefined ? {} : { enabled }),
      config,
    } satisfies ProviderInstanceConfig;
  }

  return {
    ...settings,
    providerInstances,
  };
}

type DriverAllowed = (driver: ProviderDriverKind) => boolean;
const anyDriver: DriverAllowed = () => true;

function resolveTextGenerationProvider(
  settings: ServerSettings,
  isDriverAllowed: DriverAllowed = anyDriver,
): ServerSettings {
  const selection = settings.textGenerationModelSelection;
  return isModelSelectionProviderEnabled(settings, selection) &&
    isDriverAllowed(
      settings.providerInstances[selection.instanceId]?.driver ??
        ProviderDriverKind.make(selection.instanceId),
    )
    ? settings
    : fallbackTextGenerationProvider(settings, isDriverAllowed);
}

function fallbackTextGenerationProvider(
  settings: ServerSettings,
  isDriverAllowed: DriverAllowed,
): ServerSettings {
  const fallback = fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      // A default instance id can be configured with another driver.
      isDriverAllowed(settings.providerInstances[instanceId]?.driver ?? driver) &&
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
  return fallback === null ? settings : { ...settings, textGenerationModelSelection: fallback };
}

const ATOMIC_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "backgroundActivity",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "defaultModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "textGenerationModelSelection",
  "fallbackModelSelection",
  "pullRequestMergeMethod",
  "worktreeCleanup",
  // Empty by default, these hold one whole value, which a managed policy can default.
  ...Object.entries(DEFAULT_SERVER_SETTINGS).flatMap(([key, value]) =>
    value === null ? [key] : [],
  ),
]);

// Maps whose entries are compared as a whole: a partial entry fails to decode,
// and a driver's config blob only means anything next to that driver.
const ATOMIC_ENTRY_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "providerInstances",
  "usageLimitSources",
  "usagePriceOverrides",
]);

const isAtomicSettingsValue = (key: string, inAtomicEntryMap: boolean) =>
  inAtomicEntryMap || ATOMIC_SETTINGS_KEYS.has(key);

function stripDefaultServerSettings(
  current: unknown,
  defaults: unknown,
  inAtomicEntryMap = false,
): unknown | undefined {
  if (Array.isArray(current) || Array.isArray(defaults)) {
    return Equal.equals(current, defaults) ? undefined : current;
  }

  if (
    current !== null &&
    defaults !== null &&
    typeof current === "object" &&
    typeof defaults === "object"
  ) {
    const currentRecord = current as Record<string, unknown>;
    const defaultsRecord = defaults as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(currentRecord)) {
      if (isAtomicSettingsValue(key, inAtomicEntryMap)) {
        if (!Equal.equals(currentRecord[key], defaultsRecord[key])) {
          next[key] = currentRecord[key];
        }
      } else {
        const stripped = stripDefaultServerSettings(
          currentRecord[key],
          defaultsRecord[key],
          ATOMIC_ENTRY_SETTINGS_KEYS.has(key),
        );
        if (stripped !== undefined) {
          next[key] = stripped;
        }
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  return Object.is(current, defaults) ? undefined : current;
}

type SettingsDocument = Record<string, unknown>;

const isSettingsDocument = (value: unknown): value is SettingsDocument =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SECRET_SECTIONS = ["providerInstances", "sourceControlHosts", "usageLimitSources"] as const;

/** Whether `mapSettingsSecrets` can walk a raw entry; the decoder rejects the rest. */
const isWalkableSecretEntry = (section: string, entry: unknown) =>
  isSettingsDocument(entry) &&
  (section !== "providerInstances" ||
    entry.environment === undefined ||
    (Array.isArray(entry.environment) &&
      entry.environment.every(
        (variable) => isSettingsDocument(variable) && typeof variable.name === "string",
      )));

/**
 * Rewrites secret fields into the form `mapSettingsSecrets` saves (host keys trimmed and lowercased,
 * `valueRedacted: false` dropped, non-string values removed), so settings.json wins per host it names
 * and inherited shared values match a save. Of several spellings of one host the last wins;
 * `duplicates` counts the rest.
 */
function canonicalizeSecretFields(document: SettingsDocument): {
  readonly document: SettingsDocument;
  readonly duplicates: number;
} {
  const sections: Record<string, SettingsDocument> = {};
  for (const section of SECRET_SECTIONS) {
    const value = document[section];
    if (!isSettingsDocument(value)) continue;
    sections[section] = Object.fromEntries(
      Object.entries(value).filter(([, entry]) => isWalkableSecretEntry(section, entry)),
    );
  }
  if (Object.keys(sections).length === 0) return { document, duplicates: 0 };
  const seen = new Set<string>();
  let duplicates = 0;
  const canonical = mapSettingsSecrets(
    {
      ...DEFAULT_SERVER_SETTINGS,
      ...sections,
    } as unknown as ServerSettings,
    (secret) => {
      if (secret.kind === "field") {
        if (seen.has(secret.secretName)) duplicates += 1;
        seen.add(secret.secretName);
      }
      return secret;
    },
  ) as unknown as Record<string, SettingsDocument>;
  const next = { ...document };
  for (const section of Object.keys(sections)) {
    next[section] = { ...(document[section] as SettingsDocument), ...canonical[section] };
  }
  return { document: next, duplicates };
}

/**
 * The inverse of `stripDefaultServerSettings`: objects merge key by key, while
 * atomic values, arrays, and scalars from `top` replace what `base` holds.
 */
function layerSettingsDocuments(
  base: SettingsDocument,
  top: SettingsDocument,
  atomicEntryKeys = ATOMIC_ENTRY_SETTINGS_KEYS,
  inAtomicEntryMap = false,
): SettingsDocument {
  const next = { ...base };
  for (const [key, value] of Object.entries(top)) {
    const below = next[key];
    next[key] =
      !isAtomicSettingsValue(key, inAtomicEntryMap) &&
      isSettingsDocument(value) &&
      isSettingsDocument(below)
        ? layerSettingsDocuments(below, value, atomicEntryKeys, atomicEntryKeys.has(key))
        : value;
  }
  return next;
}

/** Adds back every key path `document` holds, taking its value from `settings`. */
function restoreDocumentKeys(
  sparse: SettingsDocument,
  settings: SettingsDocument,
  document: SettingsDocument,
  inAtomicEntryMap = false,
): SettingsDocument {
  const next = { ...sparse };
  for (const [key, below] of Object.entries(document)) {
    if (!Object.hasOwn(settings, key)) continue;
    const value = settings[key];
    const kept = next[key];
    next[key] =
      !isAtomicSettingsValue(key, inAtomicEntryMap) &&
      isSettingsDocument(value) &&
      isSettingsDocument(below)
        ? restoreDocumentKeys(
            isSettingsDocument(kept) ? kept : {},
            value,
            below,
            ATOMIC_ENTRY_SETTINGS_KEYS.has(key),
          )
        : value;
  }
  return next;
}

/**
 * Plaintext shared-file secrets, keyed by secret name, for entries `settings` still inherits
 * unchanged; an edited entry is saved whole to settings.json, so its secrets go to the store.
 * Redacted secrets compare by their `resolvedValues` value; one it lacks never matches.
 */
function inheritedSecretValues(
  settings: ServerSettings,
  baseline: ServerSettings,
  resolvedValues: ReadonlyMap<string, string> = new Map(),
): ReadonlyMap<string, string> {
  const withPlainSecrets = (value: ServerSettings, stored: ReadonlyMap<string, string>) =>
    mapSettingsSecrets(value, (secret) => {
      const resolved =
        secret.sensitive && secret.redacted ? stored.get(secret.secretName) : undefined;
      return resolved === undefined ? secret : { value: resolved, redacted: false };
    });
  const ours = withPlainSecrets(settings, resolvedValues);
  const theirs = withPlainSecrets(baseline, new Map());
  const unchanged = <K extends "providerInstances" | "usageLimitSources">(key: K) =>
    Object.fromEntries(
      Object.entries(baseline[key]).filter(([id]) =>
        Equal.equals(
          (ours[key] as Record<string, unknown>)[id],
          (theirs[key] as Record<string, unknown>)[id],
        ),
      ),
    ) as ServerSettings[K];
  const inherited: ServerSettings = {
    ...baseline,
    providerInstances: unchanged("providerInstances"),
    usageLimitSources: unchanged("usageLimitSources"),
    // A local host list replaces the entire shared list, including unchanged hosts' credentials.
    easDeviceHosts: Equal.equals(ours.easDeviceHosts, theirs.easDeviceHosts)
      ? baseline.easDeviceHosts
      : [],
    simlockDeviceHosts: Equal.equals(ours.simlockDeviceHosts, theirs.simlockDeviceHosts)
      ? baseline.simlockDeviceHosts
      : [],
  };
  const values = new Map<string, string>();
  mapSettingsSecrets(inherited, (secret) => {
    if (secret.sensitive && !secret.redacted && secret.value.length > 0) {
      values.set(secret.secretName, secret.value);
    }
    return secret;
  });
  return values;
}

interface SettingsLayer {
  /**
   * What a key missing from settings.json resolves to: the defaults, with the
   * shared settings file applied when one is configured. settings.json
   * persists only where `settings` differs from it.
   */
  readonly baseline: ServerSettings;
  /**
   * The shared file is configured but missing or unusable, so `baseline` may
   * lack values settings.json overrides; every key settings.json holds is kept.
   */
  readonly keepLocalKeys: boolean;
}

// A managed generator must supply its own endpoint and cannot inherit a local API key.
const MANAGED_ATOMIC_ENTRY_KEYS = new Set([...ATOMIC_ENTRY_SETTINGS_KEYS, "textGenerators"]);

/** Managed values are leaves wherever the managed layer would replace instead of merge. */
function managedLeafPaths(
  document: SettingsDocument,
  prefix: ReadonlyArray<string> = [],
  inAtomicEntryMap = false,
): string[][] {
  return Object.entries(document).flatMap(([key, value]) =>
    !isAtomicSettingsValue(key, inAtomicEntryMap) && isSettingsDocument(value)
      ? managedLeafPaths(value, [...prefix, key], MANAGED_ATOMIC_ENTRY_KEYS.has(key))
      : [[...prefix, key]],
  );
}

/**
 * Put back what `settings` (the layer beneath managed) holds at every managed path, so a write
 * against the effective settings never persists a managed value. Objects that exist only because
 * the managed layer created them are dropped again.
 */
function restoreUnmanagedSettings(
  next: SettingsDocument,
  settings: SettingsDocument | undefined,
  managed: SettingsDocument,
  inAtomicEntryMap = false,
): SettingsDocument {
  const restored = { ...next };
  for (const [key, value] of Object.entries(managed)) {
    const nested = restored[key];
    const settingsHasKey = settings !== undefined && Object.hasOwn(settings, key);
    if (
      !isAtomicSettingsValue(key, inAtomicEntryMap) &&
      isSettingsDocument(value) &&
      isSettingsDocument(nested)
    ) {
      const below = settings?.[key];
      const child = restoreUnmanagedSettings(
        nested,
        isSettingsDocument(below) ? below : undefined,
        value,
        MANAGED_ATOMIC_ENTRY_KEYS.has(key),
      );
      if (Object.keys(child).length === 0 && !settingsHasKey) delete restored[key];
      else restored[key] = child;
    } else if (settingsHasKey) {
      restored[key] = settings[key];
    } else {
      delete restored[key];
    }
  }
  return restored;
}

interface ManagedEntry {
  readonly key: string;
  /** `key`, or `key.id` for one whole entry of an atomic entry map, for warnings. */
  readonly setting: string;
  readonly document: SettingsDocument;
}

/** What the managed layer is checked by: each top-level key, or each whole atomic entry. */
function managedEntries(document: SettingsDocument): ReadonlyArray<ManagedEntry> {
  return Object.entries(document).flatMap(([key, value]): ManagedEntry[] =>
    MANAGED_ATOMIC_ENTRY_KEYS.has(key) && isSettingsDocument(value)
      ? Object.entries(value).map(([id, entry]) => ({
          key,
          setting: `${key}.${id}`,
          document: { [key]: { [id]: entry } },
        }))
      : [{ key, setting: key, document: { [key]: value } }],
  );
}

const isFileReference = (value: unknown): value is { readonly $file: string } =>
  isSettingsDocument(value) && typeof value.$file === "string" && Object.keys(value).length === 1;

const hasFileReference = (value: unknown): boolean =>
  isFileReference(value) ||
  (Array.isArray(value)
    ? value.some(hasFileReference)
    : isSettingsDocument(value) && Object.values(value).some(hasFileReference));

const markFileReferences = (value: unknown): unknown =>
  isFileReference(value)
    ? SECRET_REDACTED
    : Array.isArray(value)
      ? value.map(markFileReferences)
      : isSettingsDocument(value)
        ? Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, markFileReferences(entry)]),
          )
        : value;

// A managed environment value comes from the file or a reference, never from the secret store.
const dropRedactionFlags = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(dropRedactionFlags)
    : isSettingsDocument(value)
      ? Object.fromEntries(
          Object.entries(value).flatMap(([key, entry]) =>
            key === "valueRedacted" ? [] : [[key, dropRedactionFlags(entry)]],
          ),
        )
      : value;

// A value read from a secret file is sensitive whatever its environment entry says.
const markReferencedEnvironmentSensitive = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(markReferencedEnvironmentSensitive)
    : isSettingsDocument(value)
      ? Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            key,
            key === "environment" && Array.isArray(entry)
              ? entry.map((variable) =>
                  isSettingsDocument(variable) && isFileReference(variable.value)
                    ? { ...variable, sensitive: true }
                    : variable,
                )
              : markReferencedEnvironmentSensitive(entry),
          ]),
        )
      : value;

// Normalizing rebuilds these from `projectSettingsOverrides`, so a managed value would never hold.
const DERIVED_SETTINGS_KEYS: ReadonlySet<string> = new Set(
  Object.keys(deriveLegacyProjectOverrides({ projectSettingsOverrides: {} })),
);

function readSettingsPath(document: unknown, path: ReadonlyArray<string>): unknown {
  return path.reduce<unknown>(
    (current, segment) => (isSettingsDocument(current) ? current[segment] : undefined),
    document,
  );
}

/** Paths to the keys of a managed value that `kept` lacks, walking objects and arrays. */
function missingKeyPaths(
  managed: unknown,
  kept: unknown,
  prefix: ReadonlyArray<string>,
): string[][] {
  if (Array.isArray(managed)) {
    return managed.flatMap((entry, index) =>
      missingKeyPaths(entry, Array.isArray(kept) ? kept[index] : undefined, [
        ...prefix,
        String(index),
      ]),
    );
  }
  if (!isSettingsDocument(managed)) return [];
  return Object.entries(managed).flatMap(([key, value]) =>
    isSettingsDocument(kept) && Object.hasOwn(kept, key)
      ? missingKeyPaths(value, kept[key], [...prefix, key])
      : [[...prefix, key]],
  );
}

/** `value` without the key at `path`; array indices are path segments too. */
function withoutSettingsKey(value: unknown, path: ReadonlyArray<string>): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      String(index) === head ? withoutSettingsKey(entry, rest) : entry,
    );
  }
  if (!isSettingsDocument(value)) return value;
  if (rest.length === 0) {
    const { [head]: _removed, ...remaining } = value;
    return remaining;
  }
  return { ...value, [head]: withoutSettingsKey(value[head], rest) };
}

const decodeProviderInstanceOption = Schema.decodeUnknownOption(ProviderInstanceConfig);
const decodeUsageLimitSourceOption = Schema.decodeUnknownOption(UsageLimitSourceConfig);
const decodeEasDeviceHostOption = Schema.decodeUnknownOption(EasDeviceHostConfig);

/** The entries of `map` that decode. */
function decodedEntries(
  map: unknown,
  decode: (entry: unknown) => Option.Option<unknown>,
): Array<readonly [string, unknown]> {
  if (!isSettingsDocument(map)) return [];
  return Object.entries(map).flatMap(([id, entry]) =>
    Option.match(decode(entry), {
      onNone: () => [],
      onSome: (decoded) => [[id, decoded] as const],
    }),
  );
}

/** The entries of `map` that are objects `keep` accepts. */
function rawEntries(
  map: unknown,
  keep: (entry: unknown) => boolean = isSettingsDocument,
): Record<string, unknown> {
  return isSettingsDocument(map)
    ? Object.fromEntries(Object.entries(map).filter(([, entry]) => keep(entry)))
    : {};
}

/**
 * Visits the credential positions of a managed document: environment values and schema-declared
 * secret fields. Entries are walked twice: decoded, so secret fields resolve by the driver names
 * and defaults the runtime sees, and raw, so an entry that fails to decode cannot hide one.
 */
function walkManagedSecrets(
  marked: SettingsDocument,
  visit: (secret: SettingsSecret) => void,
): void {
  const rawHosts = (value: unknown) =>
    Array.isArray(value)
      ? value.filter(isSettingsDocument).map((host, index) => ({
          ...host,
          id: typeof host.id === "string" ? host.id : `managed-${index}`,
        }))
      : [];
  const hosts = rawHosts(marked.easDeviceHosts);
  const decoded = {
    easDeviceHosts: hosts.flatMap((host) => Option.toArray(decodeEasDeviceHostOption(host))),
    providerInstances: Object.fromEntries(
      decodedEntries(marked.providerInstances, decodeProviderInstanceOption),
    ),
    sourceControlHosts: rawEntries(marked.sourceControlHosts),
    usageLimitSources: Object.fromEntries(
      decodedEntries(marked.usageLimitSources, decodeUsageLimitSourceOption),
    ),
  };
  const raw = {
    easDeviceHosts: hosts,
    simlockDeviceHosts: rawHosts(marked.simlockDeviceHosts),
    cloudSpeechCredentials: isSettingsDocument(marked.cloudSpeechCredentials)
      ? marked.cloudSpeechCredentials
      : {},
    textGenerators: rawEntries(marked.textGenerators),
    providerInstances: rawEntries(marked.providerInstances, (entry) =>
      isWalkableSecretEntry("providerInstances", entry),
    ),
    sourceControlHosts: decoded.sourceControlHosts,
    usageLimitSources: rawEntries(marked.usageLimitSources),
  };
  for (const sections of [decoded, raw]) {
    mapSettingsSecrets(
      { ...DEFAULT_SERVER_SETTINGS, ...sections } as unknown as ServerSettings,
      (secret) => {
        visit(secret);
        return secret;
      },
    );
  }
}

// Credentials reach the managed file only as `{ "$file": "/path" }`, since the file usually
// lives somewhere world-readable such as the Nix store. Project provider overrides accept only
// `enabled`, so any `config` or `environment` there counts as inline.
function findInlineManagedSecret(document: SettingsDocument): string | undefined {
  const marked = markFileReferences(document) as SettingsDocument;
  for (const [projectId, project] of Object.entries(rawEntries(marked.projectSettingsOverrides))) {
    const instances = rawEntries((project as SettingsDocument).providerInstances);
    for (const [instanceId, instance] of Object.entries(instances)) {
      const key = ["config", "environment"].find((field) => field in (instance as object));
      if (key !== undefined) {
        return `projectSettingsOverrides.${projectId}.providerInstances.${instanceId}.${key}`;
      }
    }
  }
  let inline: string | undefined;
  walkManagedSecrets(marked, (secret) => {
    const value = typeof secret.value === "string" ? secret.value.trim() : "";
    if (secret.sensitive && value.length > 0 && value !== SECRET_REDACTED) {
      inline ??= `secret ${secret.secretName}`;
    }
  });
  return inline;
}

/**
 * Whether `document` holds a `$file` reference outside a credential position. Client redaction
 * only hides credentials, so such a value would reach clients in plaintext.
 */
function hasMisplacedFileReference(document: SettingsDocument): boolean {
  const unvisited = new Set<string>();
  const tokenize = (value: unknown): unknown => {
    if (isFileReference(value)) {
      const token = `t3-managed-file-reference-${unvisited.size}`;
      unvisited.add(token);
      return token;
    }
    if (Array.isArray(value)) return value.map(tokenize);
    return isSettingsDocument(value)
      ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, tokenize(entry)]))
      : value;
  };
  const tokenized = tokenize(document) as SettingsDocument;
  if (unvisited.size === 0) return false;
  walkManagedSecrets(tokenized, (secret) => unvisited.delete(secret.value));
  return unvisited.size > 0;
}

interface ManagedSettingsLayer {
  readonly document: SettingsDocument;
  readonly paths: ManagedSettingPaths;
  /** Settings holding values read from `$file` references, whose schema errors are not logged. */
  readonly fromFiles: ReadonlySet<string>;
}

interface SettingsState extends SettingsLayer {
  readonly parseFailure: Option.Option<unknown>;
  /** Defaults, shared file, then settings.json: the layers writes persist into. */
  readonly settings: ServerSettings;
  readonly skippedProviderInstances: SkippedProviderInstances;
  /** `settings` with the managed layer applied; what everything else reads. */
  readonly effective: ServerSettings;
  readonly managed: ManagedSettingsLayer | undefined;
}

const decodeProjectScriptsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ProjectScript)),
);
const decodeModelSelectionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(ModelSelection)),
);

interface LegacyProjectSettingsRow {
  readonly projectId: string;
  readonly defaultModelSelection: string | null;
  readonly defaultThreadEnvMode: string | null;
  readonly autoPull: number;
  readonly scripts: string;
}

// projectSettingsFolded prevents restarts from undoing later UI resets.
function foldLegacyProjectSettings(
  settings: ServerSettings,
  rows: ReadonlyArray<LegacyProjectSettingsRow>,
): ServerSettings {
  if (settings.projectSettingsFolded) return settings;
  if (
    rows.length === 0 &&
    Object.keys(settings.projectAgentBrowserAccessOverrides).length === 0 &&
    Object.keys(settings.projectAutoPullOverrides).length === 0 &&
    Object.keys(settings.projectScriptOverrides).length === 0
  ) {
    return settings;
  }
  const entries: Record<string, ProjectSettingsOverrides> = {
    ...settings.projectSettingsOverrides,
  };
  const set = <K extends keyof ProjectSettingsOverrides>(
    projectId: string,
    key: K,
    value: ProjectSettingsOverrides[K] | undefined,
  ) => {
    if (value === undefined) return;
    const entry = entries[projectId] ?? {};
    if (Object.hasOwn(entry, key)) return;
    entries[projectId] = { ...entry, [key]: value };
  };
  for (const [projectId, value] of Object.entries(settings.projectAgentBrowserAccessOverrides)) {
    set(projectId, "enableAgentBrowserAccess", value);
  }
  for (const [projectId, value] of Object.entries(settings.projectAutoPullOverrides)) {
    set(projectId, "defaultAutoPull", value);
  }
  // A stored null resets to machine defaults, so the project's aggregate scripts must not resurface.
  const resetScripts = new Set<string>();
  for (const [projectId, value] of Object.entries(settings.projectScriptOverrides)) {
    if (value === null) resetScripts.add(projectId);
    else set(projectId, "defaultProjectScripts", value);
  }
  for (const row of rows) {
    const model = decodeModelSelectionJson(row.defaultModelSelection ?? "null");
    if (Option.isSome(model) && model.value !== null) {
      set(row.projectId, "defaultModelSelection", model.value);
    }
    if (row.defaultThreadEnvMode === "local" || row.defaultThreadEnvMode === "worktree") {
      set(row.projectId, "defaultThreadEnvMode", row.defaultThreadEnvMode);
    }
    if (row.autoPull === 1) set(row.projectId, "defaultAutoPull", true);
    const scripts = decodeProjectScriptsJson(row.scripts);
    if (Option.isSome(scripts) && scripts.value.length > 0 && !resetScripts.has(row.projectId)) {
      set(row.projectId, "defaultProjectScripts", scripts.value);
    }
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => Object.keys(entry).length > 0),
  );
  return {
    ...settings,
    projectSettingsOverrides,
    projectSettingsFolded: true,
    ...deriveLegacyProjectOverrides({ projectSettingsOverrides }),
  };
}

const makeManagedSettingsReader = (
  fs: FileSystem.FileSystem,
  settingsPath: string,
  managedSettingsPath: string | undefined,
) => {
  const managedFileError = (cause: unknown) =>
    new ServerSettingsError({
      settingsPath: managedSettingsPath ?? settingsPath,
      operation: "read-managed-file",
      cause,
    });

  const resolveManagedFileReferences = (
    value: unknown,
  ): Effect.Effect<unknown, ServerSettingsError> => {
    if (Array.isArray(value)) {
      return Effect.forEach(value, resolveManagedFileReferences);
    }
    if (!isSettingsDocument(value)) {
      return Effect.succeed(value);
    }
    if (isFileReference(value)) {
      return fs.readFileString(value.$file).pipe(
        Effect.map((contents) => contents.replace(/\r?\n$/, "")),
        Effect.mapError(managedFileError),
      );
    }
    return Effect.forEach(Object.entries(value), ([key, entry]) =>
      resolveManagedFileReferences(entry).pipe(Effect.map((resolved) => [key, resolved] as const)),
    ).pipe(Effect.map(Object.fromEntries));
  };

  const ignoreManagedSetting = (
    setting: string,
    details: {
      readonly reason: string;
      readonly paths?: ReadonlyArray<string>;
      readonly cause?: unknown;
    },
  ) =>
    Effect.logWarning("ignoring a managed setting", {
      path: managedSettingsPath,
      setting,
      ...details,
    });

  const logManagedDefect = (
    message: string,
    defect: unknown,
    details: { readonly setting?: string } = {},
  ) =>
    Effect.logError(message, {
      path: managedSettingsPath,
      ...details,
      cause: Cause.pretty(Cause.die(defect)),
    });

  const loadManagedLayer = Effect.gen(function* () {
    if (managedSettingsPath === undefined) return undefined;
    const raw = yield* fs
      .readFileString(managedSettingsPath)
      .pipe(Effect.mapError(managedFileError));
    const decoded = decodeSettingsDocumentExit(raw);
    if (decoded._tag === "Failure") {
      return yield* managedFileError(decoded.cause);
    }
    // An inline credential voids the whole file rather than one entry: it is already exposed
    // wherever the file lives, and that should not go unnoticed behind the rest still applying.
    const inlineSecret = findInlineManagedSecret(decoded.value);
    if (inlineSecret !== undefined) {
      return yield* managedFileError(
        new Error(`${inlineSecret} must reference a file with {"$file": "/path"}`),
      );
    }
    let document: SettingsDocument = {};
    const fromFiles = new Set<string>();
    for (const entry of managedEntries(decoded.value)) {
      if (!Object.hasOwn(ServerSettings.fields, entry.key)) {
        yield* ignoreManagedSetting(entry.setting, { reason: "is not a known setting" });
        continue;
      }
      if (DERIVED_SETTINGS_KEYS.has(entry.key)) {
        yield* ignoreManagedSetting(entry.setting, {
          reason: "is derived from projectSettingsOverrides; manage that instead",
        });
        continue;
      }
      // Checked before any file is read.
      if (hasMisplacedFileReference(entry.document)) {
        yield* ignoreManagedSetting(entry.setting, {
          reason: "uses $file outside a credential; $file is only for credentials",
        });
        continue;
      }
      const canonical = yield* resolveManagedFileReferences(
        markReferencedEnvironmentSensitive(entry.document),
      ).pipe(
        Effect.map((resolved) =>
          canonicalizeSecretFields(dropRedactionFlags(resolved) as SettingsDocument),
        ),
        Effect.catch((error) =>
          ignoreManagedSetting(entry.setting, {
            reason: "references a file that cannot be read",
            cause: error.cause,
          }).pipe(Effect.as(undefined)),
        ),
        Effect.catchDefect((defect) =>
          logManagedDefect("loading a managed setting failed unexpectedly; ignoring it", defect, {
            setting: entry.setting,
          }).pipe(Effect.as(undefined)),
        ),
      );
      if (canonical === undefined) continue;
      if (hasFileReference(entry.document)) fromFiles.add(entry.setting);
      yield* warnDuplicateSecretHosts(managedSettingsPath, canonical.duplicates);
      document = layerSettingsDocuments(document, canonical.document);
    }
    return {
      document,
      paths: managedLeafPaths(document),
      fromFiles,
    } satisfies ManagedSettingsLayer;
  }).pipe(
    Effect.catch((error: ServerSettingsError) =>
      Effect.logWarning("ignoring managed settings file", {
        path: managedSettingsPath,
        cause: error.cause,
      }).pipe(Effect.as(undefined)),
    ),
    Effect.catchDefect((defect) =>
      logManagedDefect(
        "loading the managed settings file failed unexpectedly; ignoring it",
        defect,
      ).pipe(Effect.as(undefined)),
    ),
  );

  const applyManagedLayer = (
    settings: ServerSettings,
    managed: SettingsDocument,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    encodeServerSettings(settings).pipe(
      Effect.flatMap((encoded) =>
        decodeServerSettings(layerSettingsDocuments(encoded, managed, MANAGED_ATOMIC_ENTRY_KEYS)),
      ),
      Effect.mapError(managedFileError),
      Effect.flatMap(normalizeServerSettings),
    );

  /**
   * Applies `managed`, also returning the managed paths the result does not keep as written:
   * missing, coerced to null, or holding a key decoding ignores. A key absent from the result
   * still counts when removing it changes the result, as when decoding migrates a legacy shape.
   */
  const enforceManagedLayer = Effect.fn("serverSettings.enforceManagedLayer")(function* (
    settings: ServerSettings,
    managed: SettingsDocument,
  ) {
    const encode = (value: ServerSettings) =>
      encodeServerSettings(value).pipe(Effect.mapError(managedFileError));
    const effective = yield* applyManagedLayer(settings, managed);
    const encoded = yield* encode(effective);
    const ignoresKey = (path: ReadonlyArray<string>) =>
      applyManagedLayer(settings, withoutSettingsKey(managed, path) as SettingsDocument).pipe(
        Effect.flatMap(encode),
        Effect.map((without) => Equal.equals(without, encoded)),
        Effect.orElseSucceed(() => false),
      );
    const dropped: string[] = [];
    for (const path of managedLeafPaths(managed)) {
      const value = readSettingsPath(managed, path);
      // Encoding omits some nulls, so the decoded form counts too.
      const kept = [readSettingsPath(encoded, path), readSettingsPath(effective, path)].filter(
        (candidate) => candidate !== undefined,
      );
      if (kept.length === 0 || (value !== null && kept.every((candidate) => candidate === null))) {
        dropped.push(path.join("."));
        continue;
      }
      const missing = kept
        .map((candidate) => missingKeyPaths(value, candidate, path))
        .reduce((fewest, next) => (next.length < fewest.length ? next : fewest));
      for (const keyPath of missing) {
        if (yield* ignoresKey(keyPath)) dropped.push(keyPath.join("."));
      }
    }
    return { effective, dropped };
  });

  const settingsStateFor = (
    layer: SettingsLayer,
    settings: ServerSettings,
    managed: ManagedSettingsLayer | undefined,
    parseFailure: Option.Option<unknown> = Option.none(),
    skippedProviderInstances: SkippedProviderInstances = EMPTY_SKIPPED_PROVIDER_INSTANCES,
  ): Effect.Effect<SettingsState> => {
    const { baseline, keepLocalKeys } = layer;
    const unmanaged: SettingsState = {
      parseFailure,
      baseline,
      keepLocalKeys,
      settings,
      skippedProviderInstances,
      effective: settings,
      managed: undefined,
    };
    if (managed === undefined) return Effect.succeed(unmanaged);
    return Effect.gen(function* () {
      const whole = yield* Effect.exit(enforceManagedLayer(settings, managed.document));
      if (Exit.isSuccess(whole) && whole.value.dropped.length === 0) {
        return { ...unmanaged, effective: whole.value.effective, managed };
      }
      // Drop only the entries not enforced as written, so the rest of the file still is.
      let document: SettingsDocument = {};
      for (const entry of managedEntries(managed.document)) {
        const rejection = yield* enforceManagedLayer(settings, entry.document).pipe(
          Effect.map(({ dropped }) =>
            dropped.length === 0
              ? undefined
              : {
                  reason: "is renamed, dropped, or coerced by the settings schema",
                  paths: dropped,
                },
          ),
          Effect.catch((error) =>
            Effect.succeed({
              reason: "does not fit the settings schema",
              ...(managed.fromFiles.has(entry.setting) ? {} : { cause: error.cause }),
            }),
          ),
          Effect.catchDefect((defect) =>
            logManagedDefect(
              "applying a managed setting failed unexpectedly; ignoring it",
              defect,
              {
                setting: entry.setting,
              },
            ).pipe(Effect.as(null)),
          ),
        );
        if (rejection === undefined) document = layerSettingsDocuments(document, entry.document);
        else if (rejection !== null) yield* ignoreManagedSetting(entry.setting, rejection);
      }
      const fitting: ManagedSettingsLayer = {
        document,
        paths: managedLeafPaths(document),
        fromFiles: managed.fromFiles,
      };
      return yield* applyManagedLayer(settings, document).pipe(
        Effect.map((effective): SettingsState => ({ ...unmanaged, effective, managed: fitting })),
        Effect.catch((error) =>
          Effect.logWarning("ignoring managed settings that do not fit the settings schema", {
            path: managedSettingsPath,
            ...(managed.fromFiles.size > 0 ? {} : { cause: error.cause }),
          }).pipe(Effect.as(unmanaged)),
        ),
      );
    }).pipe(
      // Keeping `managed` leaves writes to its paths rejected while its values are not applied.
      Effect.catchDefect((defect) =>
        logManagedDefect("applying managed settings failed unexpectedly", defect).pipe(
          Effect.as({ ...unmanaged, managed }),
        ),
      ),
    );
  };

  return { loadManagedLayer, settingsStateFor };
};

const make = Effect.gen(function* () {
  const { settingsPath, sharedSettingsPath, managedSettingsPath } =
    yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const { loadManagedLayer, settingsStateFor } = makeManagedSettingsReader(
    fs,
    settingsPath,
    managedSettingsPath,
  );
  const pathService = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const sql = yield* SqlClient.SqlClient;
  const {
    settings: managed,
    providers: managedProviders,
    summary: managedPolicy,
  } = yield* ManagedPolicy.ManagedPolicy;
  // Locks are laid over every settings value that leaves this service, never persisted.
  const toEffective = (settings: ServerSettings) =>
    resolveTextGenerationProvider(
      managedProviders.applyLimits(managed.applyLocks(settings)),
      managedProviders.isDriverAllowed,
    );
  const writeSemaphore = yield* Semaphore.make(1);
  const cacheKey = "settings" as const;
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const readConfigExists = fs.exists(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "check-exists",
          cause,
        }),
    ),
  );

  const readRawConfig = fs.readFileString(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "read-file",
          cause,
        }),
    ),
  );

  // The file before this write, parsed; read for policy defaults and kept local keys.
  const readLocalDocument = Effect.gen(function* () {
    if (!(yield* readConfigExists)) return {};
    const document = decodeSettingsDocumentExit(yield* readRawConfig);
    return Exit.isSuccess(document) ? document.value : {};
  });

  const writeSettingsAtomically = Effect.fnUntraced(
    function* (
      settings: ServerSettings,
      layer: SettingsLayer,
      skippedProviderInstances: SkippedProviderInstances = EMPTY_SKIPPED_PROVIDER_INSTANCES,
    ) {
      const stripped = (stripDefaultServerSettings(settings, layer.baseline) ??
        {}) as SettingsDocument;
      const local =
        managed.keepStored !== undefined || layer.keepLocalKeys ? yield* readLocalDocument : {};
      const sparse =
        managed.keepStored === undefined
          ? stripped
          : (managed.keepStored(stripped, settings, local, (key) =>
              ATOMIC_SETTINGS_KEYS.has(key),
            ) as SettingsDocument);
      const document = layer.keepLocalKeys ? restoreDocumentKeys(sparse, settings, local) : sparse;
      const encoded = yield* encodeServerSettingsDocument(document);
      // Some fields encode null as a missing key, which would let the shared value win again.
      const nulls = Object.keys(document).filter(
        (key) => document[key] === null && !Object.hasOwn(encoded, key),
      );
      const sparseSettingsJson = yield* encodeSettingsDocumentJson(
        restoreSkippedProviderInstances(
          {
            ...encoded,
            ...Object.fromEntries(nulls.map((key) => [key, null])),
          },
          skippedProviderInstances,
        ),
      );

      return yield* writeFileStringAtomically({
        filePath: settingsPath,
        contents: `${sparseSettingsJson}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
    },
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          cause,
        }),
    ),
  );

  const moveInlineSettingsSecrets = Effect.fn("serverSettings.moveInlineSettingsSecrets")(
    function* (settings: ServerSettings, baseline: ServerSettings) {
      // A secret the shared file supplies stays there; moving it would pin a copy in settings.json.
      const inherited = inheritedSecretValues(settings, baseline);
      const shared = new Map<string, string>();
      mapSettingsSecrets(baseline, (secret) => {
        if (secret.sensitive && !secret.redacted) shared.set(secret.secretName, secret.value);
        return secret;
      });
      const isShared = (secret: SettingsSecret) => shared.get(secret.secretName) === secret.value;
      const pending: SettingsSecret[] = [];
      mapSettingsSecrets(settings, (secret) => {
        if (
          secret.sensitive &&
          (secret.kind === "field" || isShared(secret)) &&
          !secret.redacted &&
          secret.value.length > 0 &&
          inherited.get(secret.secretName) !== secret.value
        ) {
          pending.push(secret);
        }
        return secret;
      });
      const moved = new Set<string>();
      for (const secret of pending.filter((secret) => !isShared(secret))) {
        const stored = yield* secretStore
          .set(secret.secretName, textEncoder.encode(secret.value))
          .pipe(
            Effect.as(true),
            Effect.catch(() =>
              Effect.logWarning("failed to move a settings secret into the secret store").pipe(
                Effect.as(false),
              ),
            ),
          );
        if (stored) moved.add(secret.secretName);
      }
      const sharedPending = pending.filter(isShared);
      const rollbackSharedSecrets = yield* applySettingsSecretChanges(
        sharedPending.map((secret) => ({
          kind: "write" as const,
          secretName: secret.secretName,
          value: textEncoder.encode(secret.value),
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        })),
      ).pipe(
        Effect.catch(() =>
          Effect.logWarning("failed to move shared settings secrets into the secret store").pipe(
            Effect.as(undefined),
          ),
        ),
      );
      if (rollbackSharedSecrets !== undefined) {
        for (const secret of sharedPending) moved.add(secret.secretName);
      }
      const withMoved =
        moved.size === 0
          ? settings
          : mapSettingsSecrets(settings, (secret) =>
              moved.has(secret.secretName) ? { value: "", redacted: true } : secret,
            );
      // MCP values written into the file stay as written: T3 Code never rewrites a value it was given.
      // A redacted value with nothing stored (a server renamed by hand) shows as empty, so the
      // file stops claiming a secret the server can't send. A failed read counts as stored.
      const stored = new Set<string>();
      for (const secretName of mcpServerSecretNames(withMoved)) {
        const value = yield* secretStore.get(secretName).pipe(Effect.option);
        if (Option.isNone(value) || Option.isSome(value.value)) stored.add(secretName);
      }
      const checked = forgetMissingMcpServerSecrets(withMoved, stored);
      if (checked.missing.length > 0) {
        yield* Effect.logWarning("MCP server secrets missing from the secret store", {
          variables: checked.missing,
        });
      }
      return {
        settings: checked.settings,
        sharedSecretLeftInline: rollbackSharedSecrets === undefined,
        rollbackSharedSecrets: rollbackSharedSecrets ?? Effect.void,
      };
    },
  );

  const loadSettingsFromDisk = Effect.gen(function* () {
    const shared = yield* loadSharedSettings(fs, sharedSettingsPath, managed);
    // Every patch stores `backgroundActivity` normalized. Over a shared layer the
    // loaded settings and the baseline must hold that same form, or each write
    // would persist the shared value's normalized copy.
    const normalizeBackgroundActivity = (settings: ServerSettings): ServerSettings =>
      shared === undefined
        ? settings
        : { ...settings, backgroundActivity: normalizeServerBackgroundActivitySettings(settings) };
    const baseline = normalizeBackgroundActivity(shared?.baseline ?? managed.defaults);
    const layer: SettingsLayer = {
      baseline,
      keepLocalKeys: shared !== undefined && shared.status !== "loaded",
    };
    let settings = baseline;
    let legacyProviders: Readonly<Record<string, unknown>> | undefined;
    let legacySourceControl: Parameters<typeof migrateLegacySourceControlSettings>[1] = {};
    let parseFailure = Option.none<unknown>();
    let skippedProviderInstances = EMPTY_SKIPPED_PROVIDER_INSTANCES;
    let localInstanceIds: ReadonlySet<string> = new Set();
    let localSourceControlKinds: ReadonlySet<string> = new Set();

    if (yield* readConfigExists) {
      const file = decodeSettingsFile(
        yield* readRawConfig,
        managed,
        shared === undefined ? undefined : { document: shared.document, baseline },
      );
      yield* warnDuplicateSecretHosts(settingsPath, file.duplicates);
      if (file.legacy !== undefined) {
        legacyProviders = file.legacy.providers;
        legacySourceControl = { bitbucket: file.legacy.bitbucket, github: file.legacy.github };
      }
      skippedProviderInstances = file.skippedProviderInstances;
      if (file.failure !== undefined) {
        settings = file.settings;
        parseFailure = Option.some(Cause.squash(file.failure));
        yield* Effect.logWarning("failed to parse settings.json, using defaults", {
          path: settingsPath,
          issues: Cause.pretty(file.failure),
          cause: file.failure,
        });
      } else {
        if (skippedProviderInstances.ids.length > 0) {
          yield* Effect.logWarning("skipped invalid provider instance keys in settings.json", {
            path: settingsPath,
            skippedCount: skippedProviderInstances.ids.length,
            instanceIds: skippedProviderInstances.ids
              .slice(0, 20)
              .map((id) => (id.length > 128 ? `${id.slice(0, 125)}...` : id)),
          });
        }
        settings = normalizeBackgroundActivity(file.settings);
        const document = file.document ?? {};
        if (isSettingsDocument(document.providerInstances)) {
          localInstanceIds = new Set(Object.keys(document.providerInstances));
        }
        if (isSettingsDocument(document.sourceControlHosts)) {
          localSourceControlKinds = new Set(Object.keys(document.sourceControlHosts));
        }
      }
    }
    // Settings saved by a server that kept the mode in `compactIdleThreads` move
    // it to `idleCompaction`, so that switch goes to clients as a boolean. The
    // defaults gain the field too, which tells clients this server reads modes.
    settings = withIdleCompaction(settings, globalIdleCompaction(settings));

    // A file that failed to decode must stay on disk for the user to repair.
    const settingsFileTrusted = shared?.status !== "unusable" && Option.isNone(parseFailure);
    const readProviderHistory = sql<{
      readonly providerName: string;
      readonly providerInstanceId: string | null;
    }>`
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM projection_thread_sessions
      WHERE provider_name IN ('cursor', 'opencode')
      UNION
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM provider_session_runtime
      WHERE provider_name IN ('cursor', 'opencode')
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "read-provider-history",
            cause,
          }),
      ),
    );

    const legacyProjectRows =
      settings.projectSettingsFolded || !settingsFileTrusted
        ? []
        : yield* sql<LegacyProjectSettingsRow>`
          SELECT
            project_id AS "projectId",
            default_model_selection_json AS "defaultModelSelection",
            default_thread_env_mode AS "defaultThreadEnvMode",
            auto_pull AS "autoPull",
            scripts_json AS "scripts"
          FROM projection_projects
          WHERE deleted_at IS NULL
        `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-project-settings",
                  cause,
                }),
            ),
          );

    const loaded = migrateProviderDisplayNames(
      normalizeProviderInstances(
        legacyProviders === undefined
          ? settings
          : migrateLegacyProviderSettings(
              settings,
              legacyProviders,
              yield* readProviderHistory,
              localInstanceIds,
            ),
      ),
    );
    const folded = settingsFileTrusted
      ? foldLegacyProjectSettings(loaded, legacyProjectRows)
      : loaded;
    // Remove retired keys only after copying secrets and writing the new file; failures retry on next load.
    const unstoredLegacySecrets = new Set<string>();
    // Only a shared host can replace a placeholder, and a failed read may hide a stored value.
    const noteUnstoredPlaceholder = (move: { readonly from: string; readonly to: string }) =>
      shared === undefined
        ? Effect.void
        : secretStore.get(move.to).pipe(
            Effect.map((current) => {
              if (Option.isNone(current)) unstoredLegacySecrets.add(move.from);
            }),
            Effect.ignore,
          );
    const legacySecretsCopied = yield* Effect.forEach(
      settingsFileTrusted
        ? migrateLegacySourceControlSettings(folded, legacySourceControl, localSourceControlKinds)
            .secretMoves
        : [],
      (move) =>
        secretStore.get(move.from).pipe(
          Effect.flatMap((secret) =>
            Option.isSome(secret)
              ? secretStore.set(move.to, secret.value)
              : noteUnstoredPlaceholder(move),
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("failed to copy a source control secret to its new name", {
              secretName: move.to,
            }).pipe(Effect.as(false)),
          ),
        ),
    ).pipe(Effect.map((copied) => copied.every(Boolean)));
    const hasLegacySourceControl =
      settingsFileTrusted &&
      legacySecretsCopied &&
      (legacySourceControl.bitbucket !== undefined || legacySourceControl.github !== undefined);
    const sourceControlMigration = hasLegacySourceControl
      ? migrateLegacySourceControlSettings(
          folded,
          legacySourceControl,
          localSourceControlKinds,
          unstoredLegacySecrets,
        )
      : { settings: folded, secretMoves: [], duplicates: 0 };
    yield* warnDuplicateSecretHosts(settingsPath, sourceControlMigration.duplicates);
    const {
      settings: migrated,
      sharedSecretLeftInline,
      rollbackSharedSecrets,
    } = settingsFileTrusted
      ? yield* moveInlineSettingsSecrets(sourceControlMigration.settings, baseline)
      : { settings: folded, sharedSecretLeftInline: false, rollbackSharedSecrets: Effect.void };
    if (
      !sharedSecretLeftInline &&
      (migrated !== loaded ||
        (settingsFileTrusted && legacyProviders !== undefined) ||
        hasLegacySourceControl)
    ) {
      yield* writeSettingsAtomically(migrated, layer, skippedProviderInstances).pipe(
        Effect.tapError(() => rollbackSharedSecrets),
      );
      for (const move of sourceControlMigration.secretMoves) {
        yield* secretStore.remove(move.from).pipe(Effect.ignore);
      }
    }
    return yield* settingsStateFor(
      layer,
      migrated,
      yield* loadManagedLayer,
      parseFailure,
      skippedProviderInstances,
    );
  });

  const settingsBeneathManaged = (
    current: SettingsState,
    updated: ServerSettings,
  ): Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError> => {
    const managed = current.managed;
    if (managed === undefined) return Effect.succeed(updated);
    return Effect.gen(function* () {
      const capabilities = { secretReferences: true, httpUsageLimitSources: true };
      const before = yield* encodeServerSettings(
        redactServerSettingsForClient(current.effective, capabilities),
      );
      const after = yield* encodeServerSettings(
        redactServerSettingsForClient(updated, capabilities),
      );
      const changed = managed.paths.find(
        (path) => !Equal.equals(readSettingsPath(after, path), readSettingsPath(before, path)),
      );
      if (changed !== undefined) {
        return yield* new ManagedSettingWriteError({ setting: changed.join(".") });
      }
      const restored = restoreUnmanagedSettings(
        yield* encodeServerSettings(updated),
        yield* encodeServerSettings(current.settings),
        managed.document,
      );
      return yield* decodeServerSettings(restored);
    }).pipe(
      Effect.catchTags({
        SchemaError: (cause) =>
          Effect.fail(new ServerSettingsError({ settingsPath, operation: "normalize", cause })),
      }),
    );
  };

  const settingsCache = yield* Cache.makeWith<typeof cacheKey, SettingsState, ServerSettingsError>(
    () => loadSettingsFromDisk,
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const getSettingsFromCache = Cache.get(settingsCache, cacheKey).pipe(
    Effect.map((loaded) => loaded.effective),
  );
  const reloadSettings = Cache.invalidate(settingsCache, cacheKey).pipe(
    Effect.andThen(Cache.get(settingsCache, cacheKey)),
  );

  const getStateFromCache = Cache.get(settingsCache, cacheKey);

  const materializeSettingsSecrets = Effect.fn("serverSettings.materializeSettingsSecrets")(
    function* (settings: ServerSettings): Effect.fn.Return<ServerSettings, ServerSettingsError> {
      const storedSecrets = new Map<string, string>();
      const pending = new Map<string, SettingsSecret>();
      mapSettingsSecrets(settings, (secret) => {
        if (secret.sensitive && secret.redacted) pending.set(secret.secretName, secret);
        return secret;
      });
      for (const secret of pending.values()) {
        const value = yield* secretStore.get(secret.secretName).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                operation: "read-secret",
                providerInstanceId: secret.providerInstanceId,
                environmentVariable: secret.environmentVariable,
                cause,
              }),
          ),
        );
        storedSecrets.set(
          secret.secretName,
          Option.isSome(value) ? textDecoder.decode(value.value) : "",
        );
      }
      const mcpSecrets = new Map<string, string>();
      for (const secretName of mcpServerSecretNames(settings)) {
        const value = yield* secretStore
          .get(secretName)
          .pipe(
            Effect.mapError(
              (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
            ),
          );
        if (Option.isSome(value)) mcpSecrets.set(secretName, textDecoder.decode(value.value));
      }
      return materializeMcpServerSecrets(
        mapSettingsSecrets(settings, (secret) => ({
          value:
            secret.sensitive && secret.redacted
              ? (storedSecrets.get(secret.secretName) ?? "")
              : secret.value,
          redacted: secret.sensitive && secret.kind === "environment" && secret.redacted,
        })),
        mcpSecrets,
      );
    },
  );

  // Background sweeps read settings every few seconds; reading secret files each time is wasted.
  // Every secret write rewrites the settings file, so a new cached object implies fresh secrets.
  let materialized: { readonly source: ServerSettings; readonly value: ServerSettings } | null =
    null;
  // Odd while a save changes secrets. A read overlapping one may pair the old settings with the
  // new secrets, so it returns the last whole snapshot instead, or waits when there is none.
  let secretWriteGeneration = 0;
  const bumpSecretWriteGeneration = Effect.sync(() => {
    secretWriteGeneration++;
  });
  const getMaterializedSettings: Effect.Effect<ServerSettings, ServerSettingsError> =
    Effect.suspend(() => {
      const generation = secretWriteGeneration;
      return getSettingsFromCache.pipe(
        Effect.flatMap((source) => {
          if (materialized?.source === source) return Effect.succeed(materialized.value);
          return materializeSettingsSecrets(source).pipe(
            Effect.flatMap((settings) => {
              if (generation % 2 === 0 && generation === secretWriteGeneration) {
                materialized = { source, value: toEffective(settings) };
                return Effect.succeed(materialized.value);
              }
              return materialized === null
                ? writeSemaphore.withPermits(1)(getMaterializedSettings)
                : Effect.succeed(materialized.value);
            }),
          );
        }),
      );
    });

  type SecretChange = {
    readonly secretName: string;
    readonly providerInstanceId?: string;
    readonly environmentVariable?: string;
  } & (
    | { readonly kind: "write"; readonly value: Uint8Array }
    // A renamed MCP server or variable: the value moves to the new name.
    | { readonly kind: "copy"; readonly from: string }
    | { readonly kind: "remove"; readonly operation: "remove-secret" | "remove-stale-secret" }
  );

  const persistSettingsSecrets = Effect.fn("serverSettings.persistSettingsSecrets")(function* (
    current: ServerSettings,
    requested: ServerSettings,
    baseline: ServerSettings,
  ) {
    const next = withEchoedSecretReferences(current, requested);
    // Only sensitive rows own a stored secret; a plain duplicate must not hide one from cleanup.
    const previous = new Map<string, SettingsSecret>();
    const inlineValues = new Map<string, string>();
    mapSettingsSecrets(current, (secret) => {
      if (!secret.sensitive) return secret;
      previous.set(secret.secretName, secret);
      if (!secret.redacted && secret.value.length > 0) {
        inlineValues.set(secret.secretName, secret.value);
      }
      return secret;
    });
    // What each redacted secret holds: its previous inline value, or the stored one where
    // the shared file supplies that secret, so an entry reverted to shared matches it again.
    const sharedSecretNames = new Set<string>();
    mapSettingsSecrets(baseline, (secret) => {
      if (secret.sensitive && !secret.redacted && secret.value.length > 0) {
        sharedSecretNames.add(secret.secretName);
      }
      return secret;
    });
    const resolvable: SettingsSecret[] = [];
    mapSettingsSecrets(next, (secret) => {
      if (secret.sensitive && secret.redacted) resolvable.push(secret);
      return secret;
    });
    const resolvedValues = new Map<string, string>();
    for (const secret of resolvable) {
      const inline = inlineValues.get(secret.secretName);
      if (inline !== undefined) {
        resolvedValues.set(secret.secretName, inline);
        continue;
      }
      if (!sharedSecretNames.has(secret.secretName)) continue;
      const stored = yield* secretStore.get(secret.secretName).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              operation: "read-secret",
              providerInstanceId: secret.providerInstanceId,
              environmentVariable: secret.environmentVariable,
              cause,
            }),
        ),
      );
      if (Option.isSome(stored)) {
        resolvedValues.set(secret.secretName, textDecoder.decode(stored.value));
      }
    }
    const inherited = inheritedSecretValues(next, baseline, resolvedValues);
    const changes: SecretChange[] = [];
    const nextSecretNames = new Set<string>();
    const keptSecretNames = new Set<string>();
    const writtenSecretNames = new Set<string>();
    const inlineWrites = new Map<string, SecretChange>();
    const settings = mapSettingsSecrets(next, (secret) => {
      const metadata = {
        secretName: secret.secretName,
        ...(secret.providerInstanceId !== undefined
          ? { providerInstanceId: secret.providerInstanceId }
          : {}),
        ...(secret.environmentVariable !== undefined
          ? { environmentVariable: secret.environmentVariable }
          : {}),
      };
      if (!secret.sensitive) {
        changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
        return { value: secret.value, redacted: false };
      }
      if (secret.redacted) {
        const inlineValue = inlineValues.get(secret.secretName);
        const resolved = resolvedValues.get(secret.secretName);
        const value =
          inlineValue ?? (inherited.get(secret.secretName) === resolved ? resolved : undefined);
        // Left inline so the write sees it unchanged from the shared file and omits it.
        if (value !== undefined && inherited.get(secret.secretName) === value) {
          return { value, redacted: false };
        }
        keptSecretNames.add(secret.secretName);
        nextSecretNames.add(secret.secretName);
        if (inlineValue !== undefined) {
          inlineWrites.set(secret.secretName, {
            ...metadata,
            kind: "write",
            value: textEncoder.encode(inlineValue),
          });
        }
        return { value: "", redacted: true };
      }
      if (inherited.get(secret.secretName) === secret.value) {
        return { value: secret.value, redacted: false };
      }
      if (secret.value.length === 0) {
        changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
        return { value: "", redacted: false };
      }
      nextSecretNames.add(secret.secretName);
      writtenSecretNames.add(secret.secretName);
      changes.push({ ...metadata, kind: "write", value: textEncoder.encode(secret.value) });
      return { value: "", redacted: true };
    });
    // A legacy inline value only moves to the store when no row in this save replaces it.
    for (const [secretName, change] of inlineWrites) {
      if (!writtenSecretNames.has(secretName)) changes.push(change);
    }
    for (const secret of previous.values()) {
      if (nextSecretNames.has(secret.secretName)) continue;
      if (changes.some((change) => change.secretName === secret.secretName)) continue;
      changes.push({
        kind: "remove",
        secretName: secret.secretName,
        operation: "remove-stale-secret",
        ...(secret.providerInstanceId !== undefined
          ? { providerInstanceId: secret.providerInstanceId }
          : {}),
        ...(secret.environmentVariable !== undefined
          ? { environmentVariable: secret.environmentVariable }
          : {}),
      });
    }
    // A redacted row still claims its stored secret, so a duplicate row must not remove it.
    const kept = changes.filter(
      (change) => change.kind === "write" || !keptSecretNames.has(change.secretName),
    );
    // MCP server variables keep their own secret names, which follow a rename.
    const mcp = planMcpServerSecrets(current, settings);
    for (const change of mcp.changes) {
      kept.push(
        change.kind === "write"
          ? {
              kind: "write",
              secretName: change.secretName,
              value: textEncoder.encode(change.value),
            }
          : change.kind === "copy"
            ? { kind: "copy", secretName: change.secretName, from: change.from }
            : { kind: "remove", secretName: change.secretName, operation: "remove-secret" },
      );
    }
    return { settings: mcp.settings, changes: kept };
  });

  const rollbackSettingsSecretWrites = (
    writes: ReadonlyArray<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }>,
  ) =>
    Effect.forEach(
      writes.toReversed(),
      (write) =>
        (Option.isSome(write.previousValue)
          ? secretStore.set(write.secretName, write.previousValue.value)
          : secretStore.remove(write.secretName)
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to roll back settings secret", {
              providerInstanceId: write.providerInstanceId,
              environmentVariable: write.environmentVariable,
              cause,
            }),
          ),
        ),
      { discard: true },
    );

  const applySettingsSecretChanges = (changes: ReadonlyArray<SecretChange>) => {
    const applied: Array<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }> = [];
    const rollback = Effect.suspend(() => rollbackSettingsSecretWrites(applied));
    const readSecret = (change: SecretChange, secretName: string) =>
      secretStore.get(secretName).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              operation: "read-secret",
              providerInstanceId: change.providerInstanceId,
              environmentVariable: change.environmentVariable,
              cause,
            }),
        ),
      );
    const apply = (copied: ReadonlyMap<string, Option.Option<Uint8Array>>) =>
      Effect.forEach(
        changes,
        (change) =>
          Effect.gen(function* () {
            let value: Uint8Array | undefined;
            if (change.kind === "write") value = change.value;
            if (change.kind === "copy") {
              const source = copied.get(change.secretName) ?? Option.none();
              // With nothing to copy, the target is removed: its value belongs to the replaced config.
              if (Option.isSome(source)) value = source.value;
            }
            const previousValue = yield* readSecret(change, change.secretName);
            // A store operation may mutate before reporting an error (for example chmod after rename).
            applied.push({ ...change, previousValue });
            yield* (
              value !== undefined
                ? secretStore.set(change.secretName, value)
                : secretStore.remove(change.secretName)
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ServerSettingsError({
                    settingsPath,
                    operation:
                      change.kind === "remove"
                        ? change.operation
                        : value === undefined
                          ? "remove-secret"
                          : "write-secret",
                    providerInstanceId: change.providerInstanceId,
                    environmentVariable: change.environmentVariable,
                    cause,
                  }),
              ),
            );
          }),
        { discard: true },
      );
    // Every copy reads its source before anything is written or removed, so a
    // rename that swaps two names, or drops the old one, still moves both values.
    return Effect.forEach(
      changes.filter((change) => change.kind === "copy"),
      (change) =>
        readSecret(change, change.from).pipe(
          Effect.map((source) => [change.secretName, source] as const),
        ),
    ).pipe(
      Effect.flatMap((sources) => apply(new Map(sources))),
      Effect.tapError(() => rollback),
      Effect.as(rollback),
    );
  };

  const updateAndPersistSettings = (
    patch: ServerSettingsPatch,
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
    guard?: (current: ServerSettings) => boolean,
  ): Effect.Effect<ServerSettings, ServerSettingsError | ManagedSettingWriteError> =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* reloadSettings;
        const { settings: current, effective, parseFailure, skippedProviderInstances } = state;
        if (Option.isSome(parseFailure)) {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "read-file",
            cause: parseFailure.value,
          });
        }
        if (guard) {
          // Stored settings contain redaction markers in place of the credentials being compared.
          const snapshot = yield* getMaterializedSettings;
          if (!guard(snapshot)) return snapshot;
        }
        // An older client echoes a reference as the redacted marker; restore it before vetting so
        // a removed provider's reference is cleared below rather than restored by persistence.
        const updated = yield* settingsBeneathManaged(
          state,
          withoutRedirectedSecrets(
            effective,
            withEchoedObservabilityUrls(
              effective,
              withEchoedSecretReferences(effective, yield* update(effective)),
            ),
          ),
        );
        // Vet before secrets: a variable the policy hides from clients is not one they removed.
        const vetted = managed.vetWrite(current, yield* normalizeServerSettings(updated), patch);
        if (vetted._tag === "Locked") {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "write-managed-setting",
            managedSetting: vetted.path,
            managedBy: managedPolicy?.organization,
          });
        }
        const vettedProviders = managedProviders.vetWrite(current, vetted.settings);
        if (vettedProviders._tag === "Locked") {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "write-managed-setting",
            managedSetting: vettedProviders.path,
            managedBy: managedPolicy?.organization,
          });
        }
        if (vettedProviders._tag === "Disallowed") {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "use-disallowed-provider",
            providerInstanceId: vettedProviders.instanceId,
            providerLabel: vettedProviders.label,
            managedBy: managedPolicy?.organization,
          });
        }
        // After vetting, which can keep stored variables a policy hides from clients.
        const persisted = yield* persistSettingsSecrets(
          current,
          withoutRemovedSecretProviderReferences(current, vettedProviders.settings),
          state.baseline,
        );
        const next = yield* normalizeServerSettings(persisted.settings);
        const nextState = yield* settingsStateFor(
          state,
          next,
          state.managed,
          Option.none(),
          skippedProviderInstances,
        );
        const resolved = yield* Effect.uninterruptibleMask(() =>
          Effect.gen(function* () {
            yield* bumpSecretWriteGeneration;
            const rollbackSecretChanges = yield* applySettingsSecretChanges(persisted.changes);
            const materializedExit = yield* Effect.exit(
              materializeSettingsSecrets(nextState.effective),
            );
            if (Exit.isFailure(materializedExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(materializedExit.cause);
            }
            const writeExit = yield* Effect.exit(
              writeSettingsAtomically(next, state, skippedProviderInstances),
            );
            if (Exit.isFailure(writeExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(writeExit.cause);
            }
            yield* Cache.set(settingsCache, cacheKey, nextState);
            materialized = {
              source: nextState.effective,
              value: toEffective(materializedExit.value),
            };
            return materialized.value;
          }).pipe(Effect.ensuring(bumpSecretWriteGeneration)),
        );
        yield* emitChange(resolved);
        return resolved;
      }),
    );

  const withSettingsSnapshot: ServerSettingsService["Service"]["withSettingsSnapshot"] = (use) =>
    writeSemaphore.withPermits(1)(getMaterializedSettings.pipe(Effect.flatMap(use)));

  // Changes carry secrets read under the lock, so a late consumer can't pair them with a later save.
  const revalidateAndEmit = writeSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const { effective } = yield* reloadSettings;
      const value = yield* getMaterializedSettings.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to materialize settings secrets", {
            operation: error.operation,
            providerInstanceId: error.providerInstanceId,
            environmentVariable: error.environmentVariable,
            cause: error.cause,
          }).pipe(Effect.as(toEffective(effective))),
        ),
      );
      yield* emitChange(value);
    }),
  );

  // `ready` completes once the watch is registered, or once it fails to be.
  const watchFileChanges = (filePath: string, ready: Deferred.Deferred<void>) => {
    const directory = pathService.dirname(filePath);
    const fileName = pathService.basename(filePath);
    const resolvedFilePath = pathService.resolve(filePath);
    const markReady = () => Deferred.doneUnsafe(ready, Exit.void);
    return fs.watch(directory, { onReady: markReady }).pipe(
      Stream.filter(
        (event) =>
          event.path === fileName ||
          event.path === filePath ||
          pathService.resolve(directory, event.path) === resolvedFilePath,
      ),
      Stream.as(undefined),
      Stream.ensuring(Effect.sync(markReady)),
    );
  };

  // A directory watch follows the directory's inode, so when the target's
  // directory is renamed away and another takes its path, watch the new one.
  const watchLinkTargetChanges = (linkTargetPath: string, ready: Deferred.Deferred<void>) =>
    watchDirectoryReplacements(
      (parentReady) => watchFileChanges(pathService.dirname(linkTargetPath), parentReady),
      Stream.unwrap(
        Effect.gen(function* () {
          const registered = yield* Deferred.make<void>();
          return Stream.merge(
            watchFileChanges(linkTargetPath, registered).pipe(Stream.ignoreCause({ log: true })),
            // Startup reloads once ready. Later watches trigger their own reload.
            Stream.fromEffect(
              Deferred.await(registered).pipe(Effect.andThen(Deferred.succeed(ready, undefined))),
            ).pipe(
              Stream.filter((completedStartup) => !completedStartup),
              Stream.as(undefined),
            ),
          );
        }),
      ),
    );

  const startWatcher = Effect.gen(function* () {
    const settingsDir = pathService.dirname(settingsPath);

    yield* fs.makeDirectory(settingsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "prepare-directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));

    // Watch symlink targets' directories for rewrites; re-resolve link changes to follow repointing.
    const watchSettingsFile = Effect.fnUntraced(function* (
      filePath: string,
      options: { readonly prepareLinkTargetDirectory: boolean },
    ) {
      const watchLinkTarget = Effect.gen(function* () {
        const linkTargetPath = yield* resolveSymlinkTarget(filePath).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, pathService),
        );
        if (linkTargetPath === pathService.resolve(filePath)) {
          return Option.none<string>();
        }
        if (options.prepareLinkTargetDirectory) {
          yield* fs
            .makeDirectory(pathService.dirname(linkTargetPath), { recursive: true })
            .pipe(Effect.ignore({ log: true }));
        }
        return Option.some(linkTargetPath);
      }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

      const fileReady = yield* Deferred.make<void>();
      const linkTargetReady = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const [fileEvents, resolveEvents] = yield* watchFileChanges(filePath, fileReady).pipe(
          Stream.ignoreCause({ log: true }),
          Stream.broadcastN({ n: 2, capacity: 1, strategy: "sliding" }),
        );
        // Buffer file path changes while resolving the first target.
        const linkTargetEvents = Stream.fromEffect(
          Deferred.await(fileReady).pipe(Effect.andThen(watchLinkTarget)),
        ).pipe(
          Stream.concat(resolveEvents.pipe(Stream.mapEffect(() => watchLinkTarget))),
          Stream.changes,
          Stream.switchMap(
            Option.match({
              onNone: () =>
                Stream.fromEffect(Deferred.succeed(linkTargetReady, undefined)).pipe(Stream.drain),
              onSome: (linkTargetPath) => watchLinkTargetChanges(linkTargetPath, linkTargetReady),
            }),
          ),
        );
        // Saves emit multiple events; fs.watch may fire before content is flushed.
        yield* Stream.merge(fileEvents, linkTargetEvents).pipe(
          Stream.debounce(Duration.millis(100)),
          Stream.runForEach(() => revalidateAndEmitSafely),
        );
      }).pipe(
        Effect.scoped,
        Effect.ignoreCause({ log: true }),
        Effect.ensuring(Deferred.succeed(linkTargetReady, undefined)),
        Effect.forkIn(watcherScope),
      );
      // Edits made once `start` returns must reach a registered watch.
      yield* Deferred.await(linkTargetReady);
    });

    yield* watchSettingsFile(settingsPath, { prepareLinkTargetDirectory: true });
    // Nothing is created for the read-only shared file, and its watch fails
    // independently of the settings.json watch.
    if (sharedSettingsPath !== undefined) {
      yield* watchSettingsFile(sharedSettingsPath, { prepareLinkTargetDirectory: false });
    }
  });

  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const startup = Effect.gen(function* () {
      yield* startWatcher;
      yield* reloadSettings;
    });

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  return {
    managedPolicy,
    start,
    ready: Deferred.await(startedDeferred),
    getSettings: getMaterializedSettings,
    managedSettingPaths: getStateFromCache.pipe(Effect.map((state) => state.managed?.paths ?? [])),
    updateSettings: (patch, guard) =>
      updateAndPersistSettings(
        patch,
        (current) =>
          ensureSecretProviderWritesAllowed(patch, settingsPath).pipe(
            Effect.as(applyServerSettingsPatch(current, patch)),
          ),
        guard,
      ),
    updateProviderInstance: (mutation, patch = {}) =>
      updateAndPersistSettings(patch, (current) =>
        Effect.gen(function* () {
          yield* ensureSecretProviderWritesAllowed(patch, settingsPath);
          yield* ensureProviderInstanceMutationAllowed(current, mutation, settingsPath);
          const patched = applyServerSettingsPatch(current, patch);
          return applyProviderInstanceMutation(patched, mutation);
        }),
      ),
    updateProjectMcpServer: (projectId, name, server) =>
      updateAndPersistSettings({}, (current) =>
        Effect.succeed(setProjectMcpServer(current, projectId, name, server)),
      ),
    updateProjectSettingsOverrides: (projectId, update, patch) =>
      updateAndPersistSettings(
        patch === undefined ? {} : { projectSettingsOverrides: { [projectId]: patch } },
        (current) =>
          Effect.succeed(applyProjectSettingsOverridesUpdate(current, projectId, update)),
      ),
    withSettingsSnapshot,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies ServerSettingsService["Service"];
});

export const layer = Layer.effect(ServerSettingsService, make);

/**
 * Whether the user turned off `server`'s MCP sign-in notice on this environment, or turned the
 * agent's own server of that name off.
 */
export const mcpSignInNoticeDismissed = (
  settings: Option.Option<ServerSettingsService["Service"]>,
  server: string,
) =>
  Option.isNone(settings)
    ? Effect.succeed(false)
    : settings.value.getSettings.pipe(
        Effect.map(
          (current) =>
            current.dismissedMcpSignIns.includes(server) || isAgentMcpServerOff(current, server),
        ),
        Effect.orElseSucceed(() => false),
      );
