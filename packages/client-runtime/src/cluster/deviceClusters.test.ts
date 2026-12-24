import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClusterId, ClusterRecordId, ClusterSignedRecord } from "@t3tools/contracts/cluster";
import {
  type SoftwareClusterSigner,
  clusterIdOf,
  clusterMemberKeyOf,
  clusterRecordIdOf,
  encodeClusterInvite,
  evaluateCluster,
  generateClusterPrivateKey,
  readClusterRecord,
  signClusterRecordNow,
  softwareClusterSigner,
  verifyClusterSignature,
} from "@t3tools/shared/cluster";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { BearerConnectionTarget, ConnectionBlockedError } from "../connection/model.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as DpopProof from "../relay/dpopProof.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as DeviceClusters from "./deviceClusters.ts";
import { ClusterMembershipStore, makeClusterMembershipStore } from "./membershipStore.ts";

const INVITE_SECRET = "invite-secret";

interface FakeServer {
  readonly origin: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly signer: SoftwareClusterSigner;
  readonly admission: ClusterRecordId;
  /** Signs exchange answers in this server's place, as an address that only claims to be it. */
  impostor?: SoftwareClusterSigner;
  /** Admits whoever joins with a key that is not in the cluster. */
  admitsOutsideCluster?: boolean;
}

/**
 * A cluster whose servers answer the cluster routes over a fake `fetch`. They share one set of
 * records, as servers that have finished syncing with each other do.
 */
const makeCluster = () => {
  const root = softwareClusterSigner(generateClusterPrivateKey());
  const cluster = clusterIdOf(root.publicJwk);
  const records = new Map<ClusterRecordId, ClusterSignedRecord>();
  const requests: Array<string> = [];
  /** The status reports this device sent with its syncs, by the server that took them. */
  const reports = new Map<EnvironmentId, unknown>();
  const keep = (record: ClusterSignedRecord) => {
    records.set(clusterRecordIdOf(record), record);
    return clusterRecordIdOf(record);
  };
  const view = () =>
    evaluateCluster(
      cluster,
      [...records.values()].flatMap((record) => Option.toArray(readClusterRecord(record))),
    );
  keep(signClusterRecordNow(root, { t: "genesis", cluster, name: "personal", at: 1 }));

  const servers = new Map<string, FakeServer>();
  const addServer = (name: string): FakeServer => {
    const signer = softwareClusterSigner(generateClusterPrivateKey());
    const environmentId = EnvironmentId.make(`env-${name.toLowerCase()}`);
    const origin = `https://${name.toLowerCase()}.test`;
    const admission = keep(
      signClusterRecordNow(root, {
        t: "admit",
        cluster,
        subject: clusterMemberKeyOf(signer.publicJwk),
        kind: "server",
        environmentId,
        label: name,
        serve: true,
        reach: true,
        admit: true,
        access: "full-access",
        at: 2,
      }),
    );
    keep(
      signClusterRecordNow(signer, {
        t: "route",
        cluster,
        via: admission,
        urls: [origin],
        label: name,
        seq: 1,
      }),
    );
    const server: FakeServer = { origin, environmentId, label: name, signer, admission };
    servers.set(origin, server);
    return server;
  };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const refused = (reason: string) =>
    json({ _tag: "ClusterRequestRefused", reason, message: reason }, 403);

  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const server = servers.get(url.origin);
    if (server === undefined) throw new Error(`No server at ${url.origin}`);
    requests.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    if (url.pathname === "/.well-known/t3/environment") {
      return json({
        environmentId: server.environmentId,
        label: server.label,
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0-test",
        capabilities: { repositoryIdentity: true, clusters: true, accessTokenRenewal: true },
      });
    }
    const raw = init?.body;
    const body = JSON.parse(
      typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array),
    ) as {
      readonly request: string;
      readonly have?: ReadonlyArray<ClusterRecordId>;
      readonly records?: ReadonlyArray<ClusterSignedRecord>;
    };
    const signed = Option.getOrThrow(verifyClusterSignature(body.request));
    const request = JSON.parse(signed.json) as {
      readonly aud: string;
      readonly jti: string;
      readonly secret?: string;
      readonly label?: string;
      readonly status?: unknown;
    };
    if (request.aud !== server.environmentId) return refused("invalid_request");
    for (const record of body.records ?? []) {
      if (Option.isSome(readClusterRecord(record))) keep(record);
    }
    if (url.pathname === "/api/cluster/join") {
      if (request.secret !== INVITE_SECRET) return refused("invite_rejected");
      const outsider = softwareClusterSigner(generateClusterPrivateKey());
      const admission = signClusterRecordNow(
        server.admitsOutsideCluster ? outsider : server.signer,
        {
          t: "admit",
          cluster,
          via: server.admission,
          subject: signed.signer,
          kind: "client",
          label: request.label,
          serve: false,
          reach: true,
          admit: false,
          access: "full-access",
          at: 3,
        },
      );
      if (!server.admitsOutsideCluster) keep(admission);
      return json({ admission, records: [...records.values()] });
    }
    const current = view();
    const member = current.members.some((each) => each.key === signed.signer);
    if (url.pathname === "/api/cluster/sync") {
      if (request.status !== undefined) reports.set(server.environmentId, request.status);
      if (!member) {
        const ended = new Set(
          [...current.admissions]
            .filter(([, state]) => state.record.payload.subject === signed.signer)
            .map(([id]) => id),
        );
        const removals = [...records.values()].filter((record) => {
          const read = Option.getOrThrow(readClusterRecord(record));
          return read.payload.t === "revoke" && ended.has(read.payload.target);
        });
        return removals.length === 0
          ? refused("not_a_member")
          : json({ records: removals, want: [] });
      }
      const theirs = new Set(body.have ?? []);
      return json({
        records: [...records].filter(([id]) => !theirs.has(id)).map(([, record]) => record),
        want: [...theirs].filter((id) => !records.has(id)),
      });
    }
    if (url.pathname === "/api/cluster/exchange") {
      if (!member) return refused("not_a_member");
      return json({
        response: signClusterRecordNow(server.impostor ?? server.signer, {
          t: "exchanged",
          cluster,
          re: request.jti,
          environmentId: server.environmentId,
          grant: {
            as: "client",
            credential: `pairing-for-${server.environmentId}`,
            expiresAt: 4_000_000_000,
          },
        }),
      });
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  };

  return {
    cluster,
    root,
    records,
    requests,
    reports,
    keep,
    view,
    addServer,
    fetchFn,
    inviteFrom: (server: FakeServer) =>
      encodeClusterInvite({
        cluster,
        name: "personal",
        inviter: server.environmentId,
        urls: [server.origin],
        secret: INVITE_SECRET,
      }),
  };
};

const savedEntry = (environmentId: EnvironmentId): ConnectionCatalogEntry => ({
  target: new BearerConnectionTarget({
    environmentId,
    label: environmentId,
    connectionId: `bearer:${environmentId}`,
  }),
  profile: Option.none(),
  enabled: true,
});

const refusedFor = (failureCause: "session_expired" | "session_revoked") =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: failureCause,
    hop: "server",
    failureCause,
  });

/** A device with its own proof key, whose saved environments and pairings are observable. */
const makeDevice = Effect.fn("test.makeDevice")(function* (
  fetchFn: typeof fetch,
  alreadySaved: ReadonlyArray<EnvironmentId> = [],
) {
  const key = softwareClusterSigner(generateClusterPrivateKey());
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map(alreadySaved.map((environmentId) => [environmentId, savedEntry(environmentId)])),
  );
  const pairings: Array<ConnectionOnboarding.PairingConnectionInput> = [];
  /** Why each environment's host refuses this device, until it pairs again. */
  const refusals = new Map<EnvironmentId, ConnectionBlockedError>();
  let stored: string | null = null;
  let reads = 0;
  const layer = DeviceClusters.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        RpcHttp.layerRemoteHttpClient(fetchFn),
        SecureRandom.layerWebCrypto,
        Layer.succeed(DpopProof.DeviceProofKey, { key: Effect.succeed(key) }),
        Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: { label: "Phone" } }),
        Layer.succeed(
          ClusterMembershipStore,
          makeClusterMembershipStore((next) =>
            Effect.sync(() => {
              reads += 1;
              stored = next(stored) ?? stored;
            }),
          ),
        ),
        Layer.succeed(
          EnvironmentRegistry.EnvironmentRegistry,
          EnvironmentRegistry.EnvironmentRegistry.of({
            entries,
            state: (environmentId: EnvironmentId) =>
              Effect.sync(() => {
                const lastFailure = refusals.get(environmentId) ?? null;
                return { phase: lastFailure === null ? "connected" : "blocked", lastFailure };
              }),
            remove: (environmentId: EnvironmentId) =>
              SubscriptionRef.update(entries, (saved) => {
                const next = new Map(saved);
                next.delete(environmentId);
                return next;
              }),
          } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
        ),
        Layer.succeed(
          ConnectionOnboarding.ConnectionOnboarding,
          ConnectionOnboarding.ConnectionOnboarding.of({
            registerPairing: (input: ConnectionOnboarding.PairingConnectionInput) =>
              Effect.gen(function* () {
                pairings.push(input);
                const environmentId = input.expectedEnvironmentId!;
                refusals.delete(environmentId);
                yield* SubscriptionRef.update(entries, (saved) =>
                  new Map(saved).set(environmentId, savedEntry(environmentId)),
                );
                return environmentId;
              }),
          } as unknown as ConnectionOnboarding.ConnectionOnboarding["Service"]),
        ),
      ),
    ),
  );
  const clusters = Context.get(yield* Layer.build(layer), DeviceClusters.DeviceClusters);
  return {
    key: clusterMemberKeyOf(key.publicJwk),
    clusters,
    storageReads: () => reads,
    pairings,
    refusals,
    saved: SubscriptionRef.get(entries).pipe(Effect.map((saved) => [...saved.keys()])),
    summary: (cluster: ClusterId) =>
      SubscriptionRef.get(clusters.state).pipe(
        Effect.map((state) => state.clusters.find((each) => each.cluster === cluster)),
      ),
  };
});

describe("DeviceClusters", () => {
  it.effect("polls only while a member and discovers servers added after joining", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const device = yield* makeDevice(world.fetchFn);
      yield* TestClock.adjust(0);
      const idleReads = device.storageReads();
      yield* TestClock.adjust("1 hour");
      expect(device.storageReads()).toBe(idleReads);

      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });
      const bravo = world.addServer("Bravo");
      yield* TestClock.adjust("3 seconds");
      yield* SubscriptionRef.changes(device.clusters.state).pipe(
        Stream.filter((state) =>
          state.clusters.some((cluster) =>
            cluster.members.some(
              (member) =>
                member.environmentId === bravo.environmentId && member.connection === "connected",
            ),
          ),
        ),
        Stream.runHead,
      );
      expect(yield* device.saved).toContain(bravo.environmentId);

      yield* device.clusters.leave(world.cluster);
      yield* TestClock.adjust(0);
      const afterLeave = device.storageReads();
      yield* TestClock.adjust("1 hour");
      expect(device.storageReads()).toBe(afterLeave);
    }).pipe(Effect.scoped),
  );

  it.effect("joining saves the servers this device lacked, and leaving removes only those", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const bravo = world.addServer("Bravo");
      const device = yield* makeDevice(world.fetchFn, [bravo.environmentId]);

      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });

      // Bravo was added by hand, so the cluster neither pairs with it again nor owns it.
      expect(device.pairings).toEqual([
        {
          host: `${alpha.origin}/`,
          pairingCode: `pairing-for-${alpha.environmentId}`,
          expectedEnvironmentId: alpha.environmentId,
          keyBound: true,
        },
      ]);
      const joined = yield* device.summary(world.cluster);
      expect(joined).toMatchObject({ name: "personal", standing: "member" });
      expect(
        joined?.members.map((member) => [member.label, member.self, member.connection]),
      ).toEqual([
        ["Alpha", false, "connected"],
        ["Bravo", false, "connected"],
        ["Phone", true, undefined],
      ]);

      // It tells the members what it holds: the cluster made one link, the other was by hand.
      const holds = [
        { environmentId: alpha.environmentId, via: "cluster" },
        { environmentId: bravo.environmentId, via: "manual" },
      ];
      expect(joined?.report.reaches).toEqual(holds);
      yield* device.clusters.sync(world.cluster);
      expect(world.reports.get(alpha.environmentId)).toMatchObject({ reaches: holds });

      yield* device.clusters.leave(world.cluster);

      expect(yield* device.saved).toEqual([bravo.environmentId]);
      expect(yield* device.summary(world.cluster)).toBeUndefined();
      // The servers were told, so the device no longer counts as a member there.
      expect(world.view().members.some((member) => member.key === device.key)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects a join answer that does not admit this device to the invitation's cluster",
    () =>
      Effect.gen(function* () {
        const world = makeCluster();
        const alpha = world.addServer("Alpha");
        alpha.admitsOutsideCluster = true;
        const device = yield* makeDevice(world.fetchFn);

        const error = yield* device.clusters
          .join({ invite: world.inviteFrom(alpha) })
          .pipe(Effect.flip);

        expect(error.reason).toBe("untrusted_answer");
        expect(yield* device.summary(world.cluster)).toBeUndefined();
        expect(device.pairings).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("does not sign in to an address whose exchange answer the member did not sign", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const bravo = world.addServer("Bravo");
      bravo.impostor = softwareClusterSigner(generateClusterPrivateKey());
      const device = yield* makeDevice(world.fetchFn);

      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });

      expect(device.pairings.map((pairing) => pairing.expectedEnvironmentId)).toEqual([
        alpha.environmentId,
      ]);
      const member = (yield* device.summary(world.cluster))?.members.find(
        (each) => each.environmentId === bravo.environmentId,
      );
      expect(member).toMatchObject({ connection: "pending" });
      expect(member?.problem?.reason).toBe("untrusted_answer");
    }).pipe(Effect.scoped),
  );

  it.effect("replaces a lapsed session the cluster made, but not one made by hand", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const bravo = world.addServer("Bravo");
      const device = yield* makeDevice(world.fetchFn, [bravo.environmentId]);
      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });
      device.pairings.length = 0;

      device.refusals.set(alpha.environmentId, refusedFor("session_expired"));
      device.refusals.set(bravo.environmentId, refusedFor("session_expired"));
      yield* device.clusters.sync(world.cluster);
      yield* device.clusters.sync(world.cluster);

      expect(device.pairings.map((pairing) => pairing.expectedEnvironmentId)).toEqual([
        alpha.environmentId,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a revoked session ended until the user syncs", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const device = yield* makeDevice(world.fetchFn);
      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });
      world.requests.length = 0;
      device.refusals.set(alpha.environmentId, refusedFor("session_revoked"));

      const polled = yield* SubscriptionRef.changes(device.clusters.state).pipe(
        Stream.map(({ clusters }) => clusters[0]?.lastSyncedAt ?? 0),
        Stream.filter((syncedAt) => syncedAt >= 3_000),
        Stream.runHead,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("3 seconds");
      yield* Fiber.join(polled);
      yield* device.clusters.sync(world.cluster);

      // Only the second pass, the user's, asks for a session.
      expect(world.requests.flatMap((request) => request.split("/api/cluster/")[1] ?? [])).toEqual([
        "sync",
        "sync",
        "exchange",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("ends the membership once a sync shows this device was removed", () =>
    Effect.gen(function* () {
      const world = makeCluster();
      const alpha = world.addServer("Alpha");
      const device = yield* makeDevice(world.fetchFn);
      yield* device.clusters.join({ invite: world.inviteFrom(alpha) });
      const admission = world.view().members.find((member) => member.key === device.key)!
        .admissions[0]!;

      world.keep(
        signClusterRecordNow(world.root, {
          t: "revoke",
          cluster: world.cluster,
          target: admission,
          keep: [],
          at: 5,
        }),
      );
      yield* device.clusters.sync(world.cluster);

      expect(yield* device.summary(world.cluster)).toMatchObject({ standing: "ended" });
      // An ended membership asks the cluster for nothing more.
      const asked = world.requests.length;
      yield* device.clusters.sync(world.cluster);
      expect(world.requests.length).toBe(asked);

      // The environments it saved stay until the user dismisses the cluster.
      expect(yield* device.saved).toEqual([alpha.environmentId]);
      yield* device.clusters.leave(world.cluster);
      expect(yield* device.saved).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
