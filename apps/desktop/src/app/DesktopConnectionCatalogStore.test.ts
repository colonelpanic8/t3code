// @effect-diagnostics nodeBuiltinImport:off
import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ConnectionCatalogDocument,
  setConnectionEnabledInCatalog,
} from "@t3tools/client-runtime/platform";
import { EnvironmentId, type PersistedSavedEnvironmentRecord } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const decodeConnectionCatalog = Schema.decodeEffect(
  Schema.fromJsonString(ConnectionCatalogDocument),
);
const encodeConnectionCatalog = Schema.encodeEffect(
  Schema.fromJsonString(ConnectionCatalogDocument),
);
const encodeLegacySavedEnvironments = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), records: Schema.Array(Schema.Unknown) }),
  ),
);
function managedConnectionsDocument(token: unknown) {
  return {
    version: 1,
    connections: [
      {
        environmentId: "fleet:build-host",
        label: "build-host",
        httpBaseUrl: "https://build-host/",
        wsBaseUrl: "wss://build-host/",
        token,
      },
    ],
  };
}

const getManagedToken = Effect.fn(function* (
  store: DesktopConnectionCatalogStore.DesktopConnectionCatalogStore["Service"],
) {
  const catalog = yield* store.get.pipe(
    Effect.flatMap((value) =>
      Option.isSome(value) ? Effect.succeed(value.value) : Effect.die("Expected a catalog."),
    ),
  );
  const credential = (yield* decodeConnectionCatalog(catalog)).credentials.find(
    (entry) => entry.connectionId === "managed:fleet:build-host",
  )?.credential;
  if (credential?._tag !== "BearerConnectionCredential") {
    return yield* Effect.die("Expected a managed bearer credential.");
  }
  return { catalog, token: credential.token };
});

// `key` models Electron's os_crypt key: replacing it orphans everything encrypted before.
function layerSafeStorageFor(available: boolean, key: Ref.Ref<string> | null = null) {
  const prefix = Effect.gen(function* () {
    return key === null ? "encrypted:" : `encrypted:${yield* Ref.get(key)}:`;
  });
  return Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(available),
    encryptString: (value) =>
      prefix.pipe(Effect.map((current) => textEncoder.encode(`${current}${value}`))),
    decryptString: (value) => {
      return Effect.gen(function* () {
        const decoded = textDecoder.decode(value);
        const current = yield* prefix;
        if (!decoded.startsWith(current)) {
          return yield* new ElectronSafeStorage.ElectronSafeStorageDecryptError({
            cause: new Error("invalid encrypted catalog"),
          });
        }
        return decoded.slice(current.length);
      });
    },
    selectedStorageBackend: Effect.succeedNone,
  } satisfies ElectronSafeStorage.ElectronSafeStorage["Service"]);
}

function layerFor(
  baseDir: string,
  encryptionAvailable = true,
  key: Ref.Ref<string> | null = null,
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer,
  env: Readonly<Record<string, string | undefined>> = {},
) {
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir, ...env })),
    ),
  );
  const layerSafeStorage = layerSafeStorageFor(encryptionAvailable, key);
  const layerDependencies = Layer.mergeAll(
    layerEnvironment,
    layerSafeStorage,
    NodeServices.layer,
    NodeCrypto.layer,
    fileSystemLayer,
  );
  const layerSavedEnvironments = DesktopSavedEnvironments.layer.pipe(
    Layer.provideMerge(layerDependencies),
  );

  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(layerSavedEnvironments),
    Layer.provideMerge(layerDependencies),
  );
}

const withStore = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore>,
  encryptionAvailable = true,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-connection-catalog-test-",
    });
    return yield* effect.pipe(Effect.provide(layerFor(baseDir, encryptionAvailable)));
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopConnectionCatalogStore", () => {
  const emptyCatalog =
    '{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}';

  it.effect("persists and reads an encrypted connection catalog", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalog = '{"schemaVersion":1,"targets":[]}';

        assert.isTrue(yield* store.set(catalog));
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
      }),
    ),
  );

  it.effect("does not persist when secure storage is unavailable", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        assert.isFalse(yield* store.set("{}"));
        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
      false,
    ),
  );

  it.effect("overlays declarative managed connections and removes stale managed entries", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-managed-connections-test-",
      });
      const managedConnectionsDirectory = `${baseDir}/.config/t3code`;
      const managedConnectionsPath = `${managedConnectionsDirectory}/managed-connections.json`;
      yield* fileSystem.makeDirectory(managedConnectionsDirectory, {
        recursive: true,
      });
      yield* fileSystem.writeFileString(
        managedConnectionsPath,
        '{"version":1,"connections":[{"environmentId":"fleet:ryzen-shine","label":"ryzen-shine","httpBaseUrl":"https://ryzen-shine/","wsBaseUrl":"wss://ryzen-shine/","token":"fleet-secret"}]}',
      );
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir)),
      );

      const first = yield* store.get;
      assert.isTrue(Option.isSome(first));
      if (Option.isNone(first)) return;
      const managedCatalog = yield* decodeConnectionCatalog(first.value);
      assert.deepInclude(managedCatalog.targets[0], {
        _tag: "BearerConnectionTarget",
        environmentId: EnvironmentId.make("fleet:ryzen-shine"),
        label: "ryzen-shine",
        connectionId: "managed:fleet:ryzen-shine",
      });
      assert.deepInclude(managedCatalog.profiles[0], {
        _tag: "BearerConnectionProfile",
        environmentId: EnvironmentId.make("fleet:ryzen-shine"),
        httpBaseUrl: "https://ryzen-shine/",
        wsBaseUrl: "wss://ryzen-shine/",
      });
      assert.equal(managedCatalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
      if (managedCatalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
        assert.equal(managedCatalog.credentials[0].credential.token, "fleet-secret");
      }

      const fleetId = EnvironmentId.make("fleet:ryzen-shine");
      const switchedOff = yield* encodeConnectionCatalog(
        setConnectionEnabledInCatalog(managedCatalog, fleetId, false),
      );
      assert.isTrue(yield* store.set(switchedOff));
      const reloaded = yield* store.get;
      assert.isTrue(Option.isSome(reloaded));
      if (Option.isSome(reloaded)) {
        const catalog = yield* decodeConnectionCatalog(reloaded.value);
        assert.deepEqual(catalog.disabledEnvironmentIds, []);
        assert.equal(catalog.targets.length, 1);
      }

      yield* fileSystem.writeFileString(
        managedConnectionsPath,
        '{"version":1,"connections":[{"environmentId":"fleet:ryzen-shine","label":"ryzen-shine","httpBaseUrl":"https://ryzen-shine/","wsBaseUrl":"wss://ryzen-shine/","token":"fleet-secret","enabled":false}]}',
      );
      const declaredOff = yield* store.get;
      assert.isTrue(Option.isSome(declaredOff));
      if (Option.isSome(declaredOff)) {
        const catalog = yield* decodeConnectionCatalog(declaredOff.value);
        assert.deepEqual(catalog.disabledEnvironmentIds, [fleetId]);
      }

      yield* fileSystem.writeFileString(managedConnectionsPath, '{"version":1,"connections":[]}');
      const reconciled = yield* store.get;
      assert.isTrue(Option.isSome(reconciled));
      if (Option.isSome(reconciled)) {
        const catalog = yield* decodeConnectionCatalog(reconciled.value);
        assert.deepEqual(catalog.targets, []);
        assert.deepEqual(catalog.profiles, []);
        assert.deepEqual(catalog.credentials, []);
        assert.deepEqual(catalog.disabledEnvironmentIds, []);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("resolves file-backed managed tokens on every load into the encrypted catalog", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-managed-token-file-test-",
      });
      const managedConnectionsPath = path.join(baseDir, "managed-connections.json");
      const tokenPath = path.join(baseDir, "fleet-token");
      const managedConnections = JSON.stringify(managedConnectionsDocument({ $file: tokenPath }));
      yield* fileSystem.writeFileString(managedConnectionsPath, managedConnections);
      yield* fileSystem.writeFileString(tokenPath, "  first-fleet-secret\n");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(baseDir, true, null, NodeServices.layer, {
            T3CODE_MANAGED_CONNECTIONS_FILE: managedConnectionsPath,
          }),
        ),
      );

      const first = yield* getManagedToken(store);
      assert.equal(first.token, "first-fleet-secret");

      assert.isTrue(yield* store.set(first.catalog));
      const persisted = yield* fileSystem.readFileString(
        path.join(baseDir, "userdata", "connection-catalog.json"),
      );
      assert.notInclude(persisted, "first-fleet-secret");
      const encryptedCatalog = JSON.parse(persisted).encryptedCatalog as string;
      const decrypted = textDecoder.decode(Base64.decode(encryptedCatalog).pipe(Result.getOrThrow));
      assert.isTrue(decrypted.startsWith("encrypted:"));
      assert.include(decrypted, "first-fleet-secret");
      assert.equal(yield* fileSystem.readFileString(managedConnectionsPath), managedConnections);

      yield* fileSystem.writeFileString(tokenPath, "rotated-fleet-secret\n");
      assert.equal((yield* getManagedToken(store)).token, "rotated-fleet-secret");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "isolates unusable managed tokens, removes stale credentials, and recovers on repair",
    () =>
      Effect.gen(function* () {
        const secret = "sentinel-fleet-secret";
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-managed-token-invalid-test-",
        });
        const managedConnectionsPath = path.join(baseDir, "managed-connections.json");
        const tokenPath = path.join(baseDir, "fleet-token");
        const emptyPath = path.join(baseDir, "empty-token");
        yield* fileSystem.writeFileString(tokenPath, secret);
        yield* fileSystem.writeFileString(emptyPath, " \n");
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
          Effect.provide(
            layerFor(baseDir, true, null, NodeServices.layer, {
              T3CODE_MANAGED_CONNECTIONS_FILE: managedConnectionsPath,
            }),
          ),
        );
        yield* fileSystem.writeFileString(
          managedConnectionsPath,
          JSON.stringify(managedConnectionsDocument({ $file: tokenPath })),
        );
        assert.isTrue(yield* store.set((yield* getManagedToken(store)).catalog));

        for (const invalidPath of ["fleet-token", path.join(baseDir, "missing"), emptyPath]) {
          const valid = managedConnectionsDocument("healthy-secret").connections[0];
          yield* fileSystem.writeFileString(
            managedConnectionsPath,
            JSON.stringify({
              version: 1,
              connections: [
                ...managedConnectionsDocument({ $file: invalidPath }).connections,
                { ...valid, environmentId: "fleet:healthy-host" },
              ],
            }),
          );
          const result = yield* store.get;
          assert.isTrue(Option.isSome(result));
          if (Option.isNone(result)) return;
          const catalog = yield* decodeConnectionCatalog(result.value);
          assert.deepEqual(
            catalog.targets.map((target) => target.environmentId),
            ["fleet:healthy-host"],
          );
          assert.notInclude(result.value, secret);
          assert.include(result.value, "healthy-secret");
        }
        yield* fileSystem.writeFileString(
          managedConnectionsPath,
          JSON.stringify(managedConnectionsDocument({ $file: tokenPath })),
        );
        assert.equal((yield* getManagedToken(store)).token, secret);

        for (const [document, expected] of [
          [
            JSON.stringify(managedConnectionsDocument({ $file: tokenPath, inline: secret })),
            `Failed to decode the desktop connection catalog document at ${managedConnectionsPath}.`,
          ],
          [
            JSON.stringify({ ...managedConnectionsDocument(secret), version: secret }),
            `Failed to decode the desktop connection catalog document at ${managedConnectionsPath}.`,
          ],
          [
            JSON.stringify(managedConnectionsDocument(secret)).slice(0, -3),
            `Failed to decode the desktop connection catalog document at ${managedConnectionsPath}.`,
          ],
        ] as const) {
          yield* fileSystem.writeFileString(managedConnectionsPath, document);
          const error = yield* store.get.pipe(Effect.flip);
          assert.equal(error.message, expected);
          assert.notInclude(String(error), secret);
          assert.notInclude(JSON.stringify(error), secret);
          assert.notInclude(NodeUtil.inspect(error, { depth: null }), secret);
        }
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("migrates legacy relay, SSH, bearer profile, and credential data", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const records: readonly PersistedSavedEnvironmentRecord[] = [
          {
            environmentId: EnvironmentId.make("relay-environment"),
            label: "Relay",
            httpBaseUrl: "https://relay.example.com/",
            wsBaseUrl: "wss://relay.example.com/",
            createdAt: "2026-06-01T00:00:00.000Z",
            lastConnectedAt: null,
            relayManaged: { relayUrl: "https://relay-control.example.com/" },
          },
          {
            environmentId: EnvironmentId.make("ssh-environment"),
            label: "SSH",
            httpBaseUrl: "http://127.0.0.1:41773/",
            wsBaseUrl: "ws://127.0.0.1:41773/",
            createdAt: "2026-06-02T00:00:00.000Z",
            lastConnectedAt: null,
            desktopSsh: {
              alias: "devbox",
              hostname: "devbox.example.com",
              username: "julius",
              port: 22,
            },
          },
          {
            environmentId: EnvironmentId.make("bearer-environment"),
            label: "Bearer",
            httpBaseUrl: "https://bearer.example.com/",
            wsBaseUrl: "wss://bearer.example.com/",
            createdAt: "2026-06-03T00:00:00.000Z",
            lastConnectedAt: null,
          },
        ];
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          yield* encodeLegacySavedEnvironments({
            version: 1,
            records: records.map((record) =>
              record.environmentId === "bearer-environment"
                ? {
                    ...record,
                    encryptedBearerToken: Base64.encode(
                      textEncoder.encode("encrypted:legacy-token"),
                    ),
                  }
                : record,
            ),
          }),
        );

        const migrated = yield* store.get;
        assert.isTrue(Option.isSome(migrated));
        if (Option.isNone(migrated)) {
          return;
        }
        const catalog = yield* decodeConnectionCatalog(migrated.value);

        assert.deepInclude(catalog.targets[0], {
          _tag: "RelayConnectionTarget",
          environmentId: EnvironmentId.make("relay-environment"),
          label: "Relay",
        });
        assert.deepInclude(catalog.targets[1], {
          _tag: "SshConnectionTarget",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          connectionId: "ssh:ssh-environment",
        });
        assert.deepInclude(catalog.targets[2], {
          _tag: "BearerConnectionTarget",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          connectionId: "bearer:bearer-environment",
        });
        assert.deepInclude(catalog.profiles[0], {
          _tag: "SshConnectionProfile",
          connectionId: "ssh:ssh-environment",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          target: {
            alias: "devbox",
            hostname: "devbox.example.com",
            username: "julius",
            port: 22,
          },
        });
        assert.deepInclude(catalog.profiles[1], {
          _tag: "BearerConnectionProfile",
          connectionId: "bearer:bearer-environment",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          httpBaseUrl: "https://bearer.example.com/",
          wsBaseUrl: "wss://bearer.example.com/",
        });
        assert.equal(catalog.credentials.length, 1);
        assert.equal(catalog.credentials[0]?.connectionId, "bearer:bearer-environment");
        assert.equal(catalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
        if (catalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
          assert.equal(catalog.credentials[0].credential.token, "legacy-token");
        }

        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          '{"version":1,"records":[]}',
        );
        assert.deepEqual(yield* store.get, migrated);
      }),
    ),
  );

  it.effect("surfaces malformed catalog documents without deleting them", () =>
    withStore(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(catalogPath, "{not-json");

        const error = yield* store.get.pipe(Effect.flip);
        assert.instanceOf(
          error,
          DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreDocumentDecodeError,
        );
        assert.equal(error.catalogPath, catalogPath);
        assert.exists(error.cause);
        assert.equal(yield* fileSystem.readFileString(catalogPath), "{not-json");
      }),
    ),
  );

  it.effect("preserves a catalog encrypted with a lost key and starts a fresh one", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      assert.isTrue(yield* store.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      yield* Ref.set(key, "regenerated-key");

      const results = yield* Effect.all([store.get, store.get], { concurrency: "unbounded" });
      assert.deepStrictEqual(results, [Option.none(), Option.none()]);
      const findBackups = Effect.gen(function* () {
        const backups: Array<string> = [];
        for (const name of yield* fileSystem.readDirectory(stateDir)) {
          const entryPath = path.join(stateDir, name);
          if (
            entryPath !== catalogPath &&
            (yield* fileSystem.readFileString(entryPath)) === original
          ) {
            backups.push(entryPath);
          }
        }
        return backups;
      });
      assert.equal((yield* findBackups).length, 1);

      const fresh = '{"schemaVersion":1,"targets":[],"profiles":[]}';
      assert.isTrue(yield* store.set(fresh));
      assert.deepStrictEqual(yield* store.get, Option.some(fresh));
      assert.equal((yield* findBackups).length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves the undecryptable catalog even when a save replaces it mid-read", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const writer = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      assert.isTrue(yield* writer.set(emptyCatalog));
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const original = yield* fileSystem.readFileString(catalogPath);
      const readerKey = yield* Ref.make("regenerated-key");
      const preserving = yield* Deferred.make<void>();
      const saved = yield* Deferred.make<void>();
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(
            baseDir,
            true,
            readerKey,
            Layer.succeed(FileSystem.FileSystem, {
              ...fileSystem,
              exists: (entryPath) =>
                entryPath.endsWith(".undecryptable")
                  ? Deferred.succeed(preserving, undefined).pipe(
                      Effect.andThen(Deferred.await(saved)),
                      Effect.andThen(fileSystem.exists(entryPath)),
                    )
                  : fileSystem.exists(entryPath),
            }),
          ),
        ),
      );
      const read = yield* Effect.forkChild(store.get);
      yield* Deferred.await(preserving);
      assert.isTrue(yield* writer.set(`${emptyCatalog}\n`));
      yield* Deferred.succeed(saved, undefined);
      assert.deepStrictEqual(yield* Fiber.join(read), Option.none());

      const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
        name.endsWith(".undecryptable"),
      );
      assert.equal(backups.length, 1);
      assert.equal(
        yield* fileSystem.readFileString(path.join(stateDir, backups[0] ?? "")),
        original,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps an undecryptable catalog in place when it cannot be preserved", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const writable = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const catalogPath = path.join(baseDir, "userdata", "connection-catalog.json");
      assert.isTrue(yield* writable.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      const writeFailure = (method: string) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method,
            pathOrDescriptor: catalogPath,
          }),
        );
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(
            baseDir,
            true,
            key,
            Layer.succeed(FileSystem.FileSystem, {
              ...fileSystem,
              copy: () => writeFailure("copy"),
              copyFile: () => writeFailure("copyFile"),
              link: () => writeFailure("link"),
              remove: () => writeFailure("remove"),
              rename: () => writeFailure("rename"),
              writeFile: () => writeFailure("writeFile"),
              writeFileString: () => writeFailure("writeFileString"),
            }),
          ),
        ),
      );
      yield* Ref.set(key, "regenerated-key");

      const error = yield* store.get.pipe(Effect.flip);
      assert.instanceOf(
        error,
        DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreWriteError,
      );
      assert.equal(error.operation, "preserve-undecryptable-catalog");
      const saveError = yield* store.set(emptyCatalog).pipe(Effect.flip);
      assert.equal(saveError.operation, "preserve-undecryptable-catalog");
      assert.isFalse(
        (yield* fileSystem.readDirectory(path.dirname(catalogPath))).some((name) =>
          name.endsWith(".undecryptable"),
        ),
      );
      assert.equal(yield* fileSystem.readFileString(catalogPath), original);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const savedFilesHolding = Effect.fn(function* (stateDir: string, contents: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const kept: string[] = [];
    for (const name of yield* fileSystem.readDirectory(stateDir)) {
      const file = path.join(stateDir, name);
      if ((yield* fileSystem.stat(file)).type !== "File") continue;
      if ((yield* fileSystem.readFileString(file)) === contents) kept.push(name);
    }
    return kept;
  });

  it.effect("keeps a catalog this build cannot decode when the next save replaces it", () =>
    withStore(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
        assert.isTrue(
          yield* store.set(
            '{"schemaVersion":1,"targets":[{"_tag":"FutureConnectionTarget","environmentId":"remote"}],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}',
          ),
        );
        const original = yield* fileSystem.readFileString(catalogPath);

        yield* store.get;
        assert.isTrue(yield* store.set(emptyCatalog));

        assert.isNotEmpty(yield* savedFilesHolding(environment.stateDir, original));
      }),
    ),
  );

  it.effect("preserves the original catalog when saving after key loss without reading first", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      assert.isTrue(yield* store.set(emptyCatalog));
      const original = JSON.stringify(
        JSON.parse(yield* fileSystem.readFileString(catalogPath)),
        null,
        2,
      );
      yield* fileSystem.writeFileString(catalogPath, original);

      yield* Ref.set(key, "regenerated-key");
      assert.isTrue(yield* store.set(emptyCatalog));

      const backups = yield* savedFilesHolding(stateDir, original);
      assert.equal(backups.length, 1);
      assert.isTrue(backups[0]?.endsWith(".undecryptable"));
      assert.deepStrictEqual(yield* store.get, Option.some(emptyCatalog));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
