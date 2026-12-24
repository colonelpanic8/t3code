import { msg } from "gt-i18n";
import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CLUSTER_INVITE_PREFIX,
  type ClusterExchangeRequest,
  type ClusterId,
  type ClusterJoinRequest,
  type ClusterMemberKey,
  type ClusterMemberKind,
  type ClusterRecordId,
  type ClusterRefusalReason,
  ClusterRequestRefused,
  type ClusterRevocation,
  type ClusterReach,
  type ClusterSignedRecord,
  type ClusterStatusReport,
  type ClusterSyncRequest,
} from "@t3tools/contracts/cluster";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  type ClusterMember,
  type ClusterSigner,
  type ClusterView,
  type VerifiedClusterRecord,
  clusterChainOf,
  clusterMemberKeyOf,
  clusterRecordIdOf,
  decodeClusterInvite,
  evaluateCluster,
  fitClusterStatusReport,
  readClusterExchangeGrant,
  readClusterRecord,
  readStoredClusterRecord,
  signClusterRecord,
} from "@t3tools/shared/cluster";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { isHostCredentialRefusal } from "../connection/errors.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import { normalizeHttpBaseUrl } from "../environment/endpoint.ts";
import {
  type Marked,
  MarkedText,
  messageFromError,
  translatableMessage,
} from "../errors/translatable.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { yieldToHostTimer } from "../platform/hostYield.ts";
import * as DpopProof from "../relay/dpopProof.ts";
import { makeEnvironmentHttpApiGroupClient } from "../rpc/http.ts";
import {
  ClusterMembershipStore,
  type StoredClusterMembership,
  type StoredClusterMemberships,
} from "./membershipStore.ts";

const REACH_TIMEOUT_MS = 6_000;
const REQUEST_TIMEOUT = Duration.seconds(10);
const LEAVE_ANNOUNCE_TIMEOUT = Duration.seconds(12);
const MAX_RECORDS = 4_096;
const MAX_LABEL_LENGTH = 120;
const PEER_CONCURRENCY = 4;

export class DeviceClusterError extends Schema.TaggedError<DeviceClusterError>()(
  "DeviceClusterError",
  {
    reason: Schema.Literals([
      "invalid_invite",
      "already_a_member",
      /** This device has no proof key, or could not sign with it. */
      "device_key",
      /** The member runs a T3 Code that cannot do what was asked. */
      "unsupported",
      "unreachable",
      "refused",
      /** An answer that the member expected did not sign, or that does not admit this device. */
      "untrusted_answer",
      "connect_failed",
      "storage",
    ]),
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const clusterError = (reason: DeviceClusterError["reason"], text: Marked, cause?: unknown) =>
  new DeviceClusterError({
    reason,
    ...translatableMessage(text),
    ...(cause === undefined ? {} : { cause }),
  });

const isRefused = Schema.is(ClusterRequestRefused);

function refusalText(name: string, reason: ClusterRefusalReason): Marked {
  switch (reason) {
    case "invalid_request":
      return msg`${{ name }} did not accept this device's request. If this keeps happening, check that the clocks on both are right.`;
    case "not_a_member":
      return msg`${{ name }} does not count this device as a member of the cluster.`;
    case "invite_rejected":
      return msg`${{ name }} did not accept the invitation. It may have expired or been used already.`;
    case "not_allowed":
      return msg`${{ name }} does not let this device do that in the cluster.`;
    case "unavailable":
      return msg`${{ name }} is not sharing itself with the cluster right now.`;
  }
}

/** Whether this device has a serving member's environment saved. */
export type ClusterMemberConnection =
  | "connected"
  /** Not saved yet: the member has not been reached, or connecting to it failed. */
  | "pending"
  /** The cluster saved it and it was removed on this device since. Syncing by hand saves it again. */
  | "removed";

export interface ClusterMemberSummary {
  readonly key: ClusterMemberKey;
  readonly kind: ClusterMemberKind;
  readonly label: string;
  readonly serve: boolean;
  readonly reach: boolean;
  readonly admit: boolean;
  readonly self: boolean;
  readonly environmentId: EnvironmentId | undefined;
  /** Set for a member that serves. */
  readonly connection: ClusterMemberConnection | undefined;
  /** Why the last sync or connect with this member failed. */
  readonly problem: DeviceClusterError | undefined;
}

export interface ClusterSummary {
  readonly cluster: ClusterId;
  readonly name: string;
  /** `ended` once this device is no longer a member: it left elsewhere or was removed. */
  readonly standing: "member" | "ended";
  readonly members: ReadonlyArray<ClusterMemberSummary>;
  readonly lastSyncedAt: number | undefined;
  readonly joinedAt: number;
  /** Why the last sync could not start at all. */
  readonly problem: DeviceClusterError | undefined;
  /** What this device tells the cluster it holds, as of now. */
  readonly report: ClusterStatusReport;
}

export interface DeviceClustersState {
  readonly ready: boolean;
  /** What a cluster calls this device when it joins without giving a name. */
  readonly deviceLabel: string;
  readonly clusters: ReadonlyArray<ClusterSummary>;
}

export const EMPTY_DEVICE_CLUSTERS_STATE: DeviceClustersState = Object.freeze({
  ready: false,
  deviceLabel: "",
  clusters: [],
});

export interface JoinClusterInput {
  readonly invite: string;
  /** What the cluster's members call this device. Defaults to the state's `deviceLabel`. */
  readonly label?: string;
}

/**
 * The trust clusters this device is in. Joining one saves every environment its members serve,
 * each signed in to with this device's own proof key, and keeps them in step with the cluster.
 */
export class DeviceClusters extends Context.Service<
  DeviceClusters,
  {
    readonly state: SubscriptionRef.SubscriptionRef<DeviceClustersState>;
    readonly join: (input: JoinClusterInput) => Effect.Effect<ClusterId, DeviceClusterError>;
    /**
     * Exchanges records with the members that serve, then connects to the ones this device has
     * not saved. What goes wrong with one member is reported on it in `state`, not as a failure.
     */
    readonly sync: (cluster?: ClusterId) => Effect.Effect<void, DeviceClusterError>;
    /** Tells the cluster, forgets it, and removes the environments it saved on this device. */
    readonly leave: (cluster: ClusterId) => Effect.Effect<void, DeviceClusterError>;
  }
>()("@t3tools/client-runtime/cluster/deviceClusters") {}

/** A name for this device that tells it from the user's others, such as "Pixel 9 · Android". */
function defaultClusterDeviceLabel(metadata: AuthClientPresentationMetadata): string {
  const os = metadata.os === "unknown" || metadata.os === "other" ? undefined : metadata.os;
  const device = metadata.deviceModel ?? metadata.browser ?? metadata.label;
  const named = device === "unknown" || device === "other" ? metadata.label : device;
  const label = [named, os].filter((part) => part !== undefined).join(" · ");
  return (label === "" ? "T3 Code" : label).slice(0, MAX_LABEL_LENGTH);
}

interface Reached {
  readonly origin: string;
  readonly descriptor: ExecutionEnvironmentDescriptor;
}

interface SyncTarget {
  readonly member: ClusterMember;
  readonly environmentId: EnvironmentId;
  readonly urls: ReadonlyArray<string>;
}

interface ClusterProblems {
  cluster: DeviceClusterError | undefined;
  readonly members: Map<EnvironmentId, DeviceClusterError>;
}

export interface DeviceClustersOptions {
  readonly syncInterval?: Duration.Input;
  /** How long after start the first sync waits, so it stays out of the way of launch. */
  readonly startDelay?: Duration.Input;
}

const make = Effect.fn("clientRuntime.cluster.make")(function* (options: DeviceClustersOptions) {
  const scope = yield* Scope.Scope;
  const store = yield* ClusterMembershipStore;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const proofKey = yield* Effect.serviceOption(DpopProof.DeviceProofKey);
  const deviceLabel = defaultClusterDeviceLabel(presentation.metadata);
  const state = yield* SubscriptionRef.make(EMPTY_DEVICE_CLUSTERS_STATE);
  const passLock = yield* Semaphore.make(1);
  const problems = new Map<ClusterId, ClusterProblems>();

  // Signatures are checked once per record however often a cluster is worked out.
  const known = new Map<ClusterRecordId, VerifiedClusterRecord>();
  const remember = (record: Option.Option<VerifiedClusterRecord>) => {
    if (Option.isSome(record)) {
      if (known.size > MAX_RECORDS * 4) known.clear();
      known.set(record.value.id, record.value);
    }
    return record;
  };
  const readKept = (record: string) => {
    const seen = known.get(clusterRecordIdOf(record));
    return seen === undefined ? remember(readStoredClusterRecord(record)) : Option.some(seen);
  };
  const verify = (records: ReadonlyArray<string>) =>
    Effect.forEach(records, (record) => {
      const seen = known.get(clusterRecordIdOf(record));
      return seen === undefined
        ? // Each check blocks a phone for a moment, so the host gets a turn between them.
          yieldToHostTimer.pipe(Effect.map(() => remember(readClusterRecord(record))))
        : Effect.succeedSome(seen);
    }).pipe(Effect.map((read) => read.flatMap((record) => Option.toArray(record))));

  const recordsOf = (membership: StoredClusterMembership) =>
    membership.records.flatMap((record) => Option.toArray(readKept(record)));
  const viewOf = (membership: StoredClusterMembership) =>
    evaluateCluster(membership.cluster, recordsOf(membership));
  const selfIn = (membership: StoredClusterMembership, view: ClusterView) =>
    view.members.find((member) => member.key === membership.member);

  /** Takes in checked records, keeping exactly the ones that count. */
  const withRecords = (
    membership: StoredClusterMembership,
    incoming: ReadonlyArray<VerifiedClusterRecord>,
  ): StoredClusterMembership => {
    const existing = recordsOf(membership);
    const held = new Set(existing.map((record) => record.id));
    const fresh = incoming.filter((record) => {
      if (record.payload.cluster !== membership.cluster || held.has(record.id)) return false;
      held.add(record.id);
      return true;
    });
    if (fresh.length === 0) return membership;
    const view = evaluateCluster(membership.cluster, [...existing, ...fresh]);
    const kept = [...existing, ...fresh].filter((record) => view.accepted.has(record.id));
    const unchanged =
      kept.length === existing.length && existing.every((record) => view.accepted.has(record.id));
    if (unchanged || kept.length > MAX_RECORDS) return membership;
    return {
      ...membership,
      name: view.name ?? membership.name,
      records: kept.map((record) => record.record),
    };
  };

  /**
   * The environments this device has saved, members' first: one a cluster saved counts as the
   * cluster's, any other as made by hand. This app's own local environment is not a connection.
   */
  const reportOf = (
    stored: StoredClusterMemberships,
    membership: StoredClusterMembership,
    view: ClusterView,
    entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
    nowMillis: number,
  ): ClusterStatusReport => {
    const members = new Set(view.members.flatMap((member) => member.environmentId ?? []));
    const fromClusters = new Set(stored.flatMap((each) => each.added));
    const failing = problems.get(membership.cluster)?.members;
    const reaches = [...entries].flatMap(([environmentId, entry]): Array<ClusterReach> => {
      if (!entry.enabled || entry.target._tag === "PrimaryConnectionTarget") return [];
      const label = entry.target.label.slice(0, MAX_LABEL_LENGTH).trim();
      return [
        {
          environmentId,
          ...(members.has(environmentId) || label === "" ? {} : { label }),
          via: fromClusters.has(environmentId) ? "cluster" : "manual",
          ...(failing?.has(environmentId) ? { failing: true as const } : {}),
        },
      ];
    });
    reaches.sort(
      (left, right) =>
        Number(members.has(right.environmentId)) - Number(members.has(left.environmentId)) ||
        (left.environmentId < right.environmentId ? -1 : 1),
    );
    return fitClusterStatusReport({ at: Math.floor(nowMillis / 1_000), reaches });
  };

  const summarize = (
    stored: StoredClusterMemberships,
    membership: StoredClusterMembership,
    entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
    nowMillis: number,
  ): ClusterSummary => {
    const view = viewOf(membership);
    const seen = problems.get(membership.cluster);
    const members = view.members.map((member): ClusterMemberSummary => {
      const environmentId = member.environmentId;
      return {
        key: member.key,
        kind: member.kind,
        label: member.label,
        serve: member.serve,
        reach: member.reach,
        admit: member.admit,
        self: member.key === membership.member,
        environmentId,
        connection:
          !member.serve || environmentId === undefined
            ? undefined
            : entries.has(environmentId)
              ? "connected"
              : membership.added.includes(environmentId)
                ? "removed"
                : "pending",
        problem: environmentId === undefined ? undefined : seen?.members.get(environmentId),
      };
    });
    return {
      cluster: membership.cluster,
      name: view.name ?? membership.name,
      standing: selfIn(membership, view) === undefined ? "ended" : "member",
      members: members.sort(
        (left, right) =>
          Number(right.kind === "server") - Number(left.kind === "server") ||
          (left.label < right.label ? -1 : left.label > right.label ? 1 : 0),
      ),
      lastSyncedAt: membership.lastSyncedAt,
      joinedAt: membership.joinedAt,
      problem: seen?.cluster,
      report: reportOf(stored, membership, view, entries, nowMillis),
    };
  };

  const publish = (memberships: StoredClusterMemberships) =>
    Effect.all([SubscriptionRef.get(registry.entries), Clock.currentTimeMillis]).pipe(
      Effect.flatMap(([entries, now]) =>
        SubscriptionRef.set(state, {
          ready: true,
          deviceLabel,
          clusters: memberships
            .map((membership) => summarize(memberships, membership, entries, now))
            .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
        }),
      ),
    );

  const storageError = (cause: unknown) =>
    clusterError("storage", msg("This device's clusters could not be read or saved."), cause);
  const update = (change: (stored: StoredClusterMemberships) => StoredClusterMemberships) =>
    store.update(change).pipe(Effect.mapError(storageError), Effect.tap(publish));
  const readAll = update((stored) => stored);
  const updateOne = (
    cluster: ClusterId,
    change: (membership: StoredClusterMembership) => StoredClusterMembership,
  ) =>
    update((stored) => {
      const index = stored.findIndex((membership) => membership.cluster === cluster);
      const current = stored[index];
      if (current === undefined) return stored;
      const next = change(current);
      return next === current
        ? stored
        : stored.map((membership, at) => (at === index ? next : membership));
    }).pipe(Effect.map((stored) => stored.find((membership) => membership.cluster === cluster)));

  const deviceSigner = Effect.gen(function* () {
    const noKey = (cause?: unknown) =>
      clusterError(
        "device_key",
        msg(
          "This device has no key of its own to prove who it is, so it cannot join or use a cluster.",
        ),
        cause,
      );
    if (Option.isNone(proofKey)) return yield* noKey();
    const key = yield* proofKey.value.key.pipe(Effect.mapError(noKey));
    const signer: ClusterSigner<DeviceClusterError> = {
      publicJwk: key.publicJwk,
      sign: (bytes) =>
        key
          .sign(bytes)
          .pipe(
            Effect.mapError((cause) =>
              clusterError(
                "device_key",
                msg("This device could not sign the request with its key."),
                cause,
              ),
            ),
          ),
    };
    return { signer, key: clusterMemberKeyOf(key.publicJwk) };
  });

  const signedRequest = Effect.fnUntraced(function* <
    Body extends ClusterJoinRequest | ClusterSyncRequest | ClusterExchangeRequest,
  >(
    signer: ClusterSigner<DeviceClusterError>,
    cluster: ClusterId,
    audience: EnvironmentId,
    body: Omit<Body, "cluster" | "aud" | "iat" | "jti">,
  ) {
    const jti = yield* random.uuidV4();
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
    const request = yield* signClusterRecord(signer, {
      ...body,
      cluster,
      aud: audience,
      iat,
      jti,
    });
    return { jti, request };
  });

  /** The first address that answers as the environment expected. Addresses are only hints. */
  const reach = (
    urls: ReadonlyArray<string>,
    environmentId: EnvironmentId,
    unreachable: () => DeviceClusterError,
  ): Effect.Effect<Reached, DeviceClusterError> => {
    const origins = [
      ...new Set(
        urls.flatMap((url) => {
          try {
            return [normalizeHttpBaseUrl(url)];
          } catch {
            return [];
          }
        }),
      ),
    ];
    if (origins.length === 0) return Effect.fail(unreachable());
    return Effect.raceAll(
      origins.map((origin) =>
        fetchRemoteEnvironmentDescriptor({
          httpBaseUrl: origin,
          timeoutMs: REACH_TIMEOUT_MS,
        }).pipe(
          Effect.filterOrFail(
            (descriptor) => descriptor.environmentId === environmentId,
            () => undefined,
          ),
          Effect.map((descriptor) => ({ origin, descriptor })),
        ),
      ),
    ).pipe(Effect.mapError(unreachable), Effect.provideService(HttpClient.HttpClient, httpClient));
  };

  const memberUnreachable = (name: string) => () =>
    clusterError("unreachable", msg`${{ name }} did not answer at any of its addresses.`);

  type ClusterApi = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<"cluster">>>;
  const ask = <A, E>(
    name: string,
    at: Reached,
    request: (api: ClusterApi) => Effect.Effect<A, E>,
  ): Effect.Effect<A, DeviceClusterError> =>
    makeEnvironmentHttpApiGroupClient(at.origin, "cluster").pipe(
      Effect.flatMap(request),
      Effect.mapError((error) =>
        isRefused(error)
          ? clusterError("refused", refusalText(name, error.reason), error)
          : clusterError(
              "unreachable",
              msg`${{ name }} did not answer the cluster request at ${{ url: at.origin }}.`,
              error,
            ),
      ),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            clusterError(
              "unreachable",
              msg`${{ name }} did not answer the cluster request at ${{ url: at.origin }}.`,
            ),
          ),
      }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );

  const requireClusters = (at: Reached) =>
    at.descriptor.capabilities.clusters === true
      ? Effect.void
      : Effect.fail(
          clusterError(
            "unsupported",
            msg`Update T3 Code on ${{ name: at.descriptor.label }} to use clusters.`,
          ),
        );
  // What a member gives a client only its proof key can redeem, and only a host that renews
  // key-bound sessions takes one.
  const requireKeyBoundSessions = (at: Reached) =>
    at.descriptor.capabilities.accessTokenRenewal === true
      ? Effect.void
      : Effect.fail(
          clusterError(
            "unsupported",
            msg`Update T3 Code on ${{ name: at.descriptor.label }} so this device can sign in to it with its own key.`,
          ),
        );

  const chainOf = (view: ClusterView, self: ClusterMember): ReadonlyArray<ClusterSignedRecord> => [
    ...new Set(self.admissions.flatMap((admission) => clusterChainOf(view, admission))),
  ];

  /** The members to exchange records with: those that serve, at their routes or as invited. */
  const targetsOf = (
    membership: StoredClusterMembership,
    view: ClusterView,
  ): ReadonlyArray<SyncTarget> =>
    view.members.flatMap((member) => {
      const environmentId = member.environmentId;
      if (member.key === membership.member || !member.serve || environmentId === undefined) {
        return [];
      }
      const seeded = membership.seed.environmentId === environmentId ? membership.seed.urls : [];
      const urls = [...new Set([...member.urls, ...seeded])];
      return urls.length === 0 ? [] : [{ member, environmentId, urls }];
    });

  const merge = (cluster: ClusterId, incoming: ReadonlyArray<string>) =>
    verify(incoming).pipe(
      Effect.flatMap((records) =>
        updateOne(cluster, (membership) => withRecords(membership, records)),
      ),
    );

  const syncWith = Effect.fn("clientRuntime.cluster.syncWith")(function* (
    signer: ClusterSigner<DeviceClusterError>,
    cluster: ClusterId,
    target: SyncTarget,
    chain: ReadonlyArray<ClusterSignedRecord>,
    reached: Map<EnvironmentId, Reached>,
  ) {
    const name = target.member.label;
    const at = yield* reach(target.urls, target.environmentId, memberUnreachable(name));
    reached.set(target.environmentId, at);
    const held = Effect.map(
      readAll,
      (stored) => stored.find((membership) => membership.cluster === cluster)?.records ?? [],
    );
    const exchange = Effect.fnUntraced(function* (
      offered: ReadonlyArray<ClusterSignedRecord>,
      status?: ClusterStatusReport,
    ) {
      const { request } = yield* signedRequest<ClusterSyncRequest>(
        signer,
        cluster,
        target.environmentId,
        status === undefined ? { t: "sync" } : { t: "sync", status },
      );
      const have = (yield* held).map(clusterRecordIdOf);
      const answer = yield* ask(name, at, (api) =>
        api.sync({ payload: { request, have, records: offered } }),
      );
      yield* merge(cluster, answer.records);
      return answer.want;
    });
    const report = (yield* SubscriptionRef.get(state)).clusters.find(
      (summary) => summary.cluster === cluster,
    )?.report;
    const wanted = new Set(yield* exchange(chain, report));
    if (wanted.size === 0) return;
    yield* exchange((yield* held).filter((record) => wanted.has(clusterRecordIdOf(record))));
  });

  /** Asks a serving member for a pairing only this device's key can redeem, and redeems it. */
  const connectTo = Effect.fn("clientRuntime.cluster.connectTo")(function* (
    signer: ClusterSigner<DeviceClusterError>,
    cluster: ClusterId,
    self: ClusterMember,
    target: SyncTarget,
    chain: ReadonlyArray<ClusterSignedRecord>,
    reached: ReadonlyMap<EnvironmentId, Reached>,
  ) {
    const name = target.member.label;
    const environmentId = target.environmentId;
    const at =
      reached.get(environmentId) ??
      (yield* reach(target.urls, environmentId, memberUnreachable(name)));
    yield* requireKeyBoundSessions(at);
    const { jti, request } = yield* signedRequest<ClusterExchangeRequest>(
      signer,
      cluster,
      environmentId,
      { t: "exchange", label: self.label },
    );
    const answer = yield* ask(name, at, (api) =>
      api.exchange({ payload: { request, records: chain } }),
    );
    yield* yieldToHostTimer;
    // Only the member asked can sign this, so an address that merely answers as its
    // environment is never signed in to.
    const grant = readClusterExchangeGrant(answer.response, {
      signer: target.member.key,
      cluster,
      environmentId,
      jti,
    });
    if (Option.isNone(grant) || grant.value.as !== "client") {
      return yield* clusterError(
        "untrusted_answer",
        msg`${{ name }} did not prove it is the cluster member it says it is, so this device did not connect to it.`,
      );
    }
    yield* onboarding
      .registerPairing({
        host: at.origin,
        pairingCode: grant.value.credential,
        expectedEnvironmentId: environmentId,
        keyBound: true,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new DeviceClusterError({
              reason: "connect_failed",
              ...messageFromError(cause),
              cause,
            }),
        ),
      );
    // One cluster owns an environment it saved, so leaving another never removes it.
    const stored = yield* update((all) =>
      all.map((membership) => {
        const owns = membership.added.includes(environmentId);
        if (membership.cluster === cluster) {
          return owns ? membership : { ...membership, added: [...membership.added, environmentId] };
        }
        return owns
          ? { ...membership, added: membership.added.filter((each) => each !== environmentId) }
          : membership;
      }),
    );
    if (!stored.some((membership) => membership.cluster === cluster)) {
      // The cluster was left while this was connecting.
      yield* registry.remove(environmentId).pipe(Effect.ignore);
    }
  });

  /**
   * Whether a member refused the session it gave this device, so membership has to get a new one.
   * A revoked session was ended on purpose, so replacing it waits until the user asks.
   */
  const sessionLapsed = (
    environmentId: EnvironmentId,
    entry: ConnectionCatalogEntry,
    options: { readonly reconnect: boolean },
  ) =>
    entry.enabled
      ? registry.state(environmentId).pipe(
          Effect.map(
            ({ phase, lastFailure }) =>
              phase === "blocked" &&
              lastFailure?.reason === "authentication" &&
              isHostCredentialRefusal(lastFailure) &&
              (options.reconnect || lastFailure.failureCause !== "session_revoked"),
          ),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);

  const syncCluster = Effect.fn("clientRuntime.cluster.syncCluster")(function* (
    cluster: ClusterId,
    options: { readonly reconnect: boolean },
  ) {
    const find = (stored: StoredClusterMemberships) =>
      stored.find((membership) => membership.cluster === cluster);
    const before = find(yield* readAll);
    if (before === undefined) return;
    const startView = viewOf(before);
    const startSelf = selfIn(before, startView);
    if (startSelf === undefined) return;
    const { signer, key } = yield* deviceSigner;
    if (key !== before.member) {
      return yield* clusterError(
        "device_key",
        msg("This device's key has changed since it joined this cluster. Leave it and join again."),
      );
    }
    const found: ClusterProblems = { cluster: undefined, members: new Map() };
    const reached = new Map<EnvironmentId, Reached>();
    let synced = false;
    yield* Effect.forEach(
      targetsOf(before, startView),
      (target) =>
        syncWith(signer, cluster, target, chainOf(startView, startSelf), reached).pipe(
          Effect.match({
            onSuccess: () => void (synced = true),
            onFailure: (error) => void found.members.set(target.environmentId, error),
          }),
        ),
      { concurrency: PEER_CONCURRENCY, discard: true },
    );
    const now = yield* Clock.currentTimeMillis;
    const after = synced
      ? yield* updateOne(cluster, (membership) => ({ ...membership, lastSyncedAt: now }))
      : find(yield* readAll);
    if (after === undefined) return;
    const view = viewOf(after);
    const self = selfIn(after, view);
    if (self !== undefined) {
      const saved = yield* SubscriptionRef.get(registry.entries);
      const chain = chainOf(view, self);
      for (const target of targetsOf(after, view)) {
        const environmentId = target.environmentId;
        const entry = saved.get(environmentId);
        const owned = after.added.includes(environmentId);
        // Connections made by hand are left alone, and an environment the cluster saved and the
        // user removed stays removed until asked for.
        const wanted =
          entry === undefined
            ? !owned || options.reconnect
            : owned && (yield* sessionLapsed(environmentId, entry, options));
        if (!wanted) continue;
        yield* connectTo(signer, cluster, self, target, chain, reached).pipe(
          Effect.match({
            onSuccess: () => void found.members.delete(environmentId),
            onFailure: (error) => void found.members.set(environmentId, error),
          }),
        );
      }
    }
    problems.set(cluster, found);
  });

  const syncAll = (only: ClusterId | undefined, options: { readonly reconnect: boolean }) =>
    passLock.withPermits(1)(
      Effect.gen(function* () {
        const stored = yield* readAll;
        yield* Effect.forEach(
          stored.filter((membership) => only === undefined || membership.cluster === only),
          ({ cluster }) =>
            syncCluster(cluster, options).pipe(
              Effect.catch((error) =>
                Effect.sync(() => {
                  problems.set(cluster, { cluster: error, members: new Map() });
                }),
              ),
            ),
          { discard: true },
        );
        yield* readAll;
      }),
    );

  const join: DeviceClusters["Service"]["join"] = Effect.fn("clientRuntime.cluster.join")(
    function* (input) {
      const invited = decodeClusterInvite(input.invite);
      if (Option.isNone(invited)) {
        return yield* clusterError(
          "invalid_invite",
          msg`That is not a cluster invitation. Paste the whole code, which starts with ${{ prefix: CLUSTER_INVITE_PREFIX }}`,
        );
      }
      const { cluster, inviter, urls, secret, name } = invited.value;
      const { signer, key } = yield* deviceSigner;
      const existing = (yield* readAll).find((membership) => membership.cluster === cluster);
      if (
        existing !== undefined &&
        existing.member === key &&
        selfIn(existing, viewOf(existing)) !== undefined
      ) {
        return yield* clusterError(
          "already_a_member",
          msg`This device is already in ${{ name: viewOf(existing).name ?? name }}.`,
        );
      }
      const at = yield* reach(urls, inviter, () =>
        clusterError(
          "unreachable",
          msg`The member that made this invitation to ${{ name }} did not answer at any of the invitation's addresses.`,
        ),
      );
      yield* requireClusters(at);
      // Checked before the invitation is spent: joining a cluster this device cannot sign in
      // to would leave it a member with no environments.
      yield* requireKeyBoundSessions(at);
      const label = (input.label?.trim() || deviceLabel).slice(0, MAX_LABEL_LENGTH);
      const { request } = yield* signedRequest<ClusterJoinRequest>(signer, cluster, inviter, {
        t: "join",
        secret,
        kind: "client",
        label,
        serve: false,
        reach: true,
        admit: false,
      });
      const joined = yield* ask(at.descriptor.label, at, (api) =>
        api.join({ payload: { request } }),
      );
      // The invitation names the cluster by its creating key, so the answer proves itself: this
      // device's admission has to trace back to that key or the inviting member is not in it.
      const records = yield* verify([joined.admission, ...joined.records]);
      const admitted = evaluateCluster(cluster, records);
      const accepted = admitted.members.find((member) => member.key === key);
      if (
        accepted?.kind !== "client" ||
        !accepted.reach ||
        accepted.admit ||
        !accepted.admissions.includes(clusterRecordIdOf(joined.admission))
      ) {
        return yield* clusterError(
          "untrusted_answer",
          msg`${{ host: at.descriptor.label }} answered, but its answer does not admit this device to ${{ name }}.`,
        );
      }
      const joinedAt = yield* Clock.currentTimeMillis;
      yield* update((stored) => {
        const current = stored.find((membership) => membership.cluster === cluster);
        // A key that changed since an earlier join holds none of that membership's standing.
        const base: StoredClusterMembership =
          current !== undefined && current.member === key
            ? current
            : {
                cluster,
                name,
                member: key,
                records: [],
                seed: { environmentId: inviter, urls },
                added: current?.added ?? [],
                joinedAt,
              };
        const next = withRecords({ ...base, seed: { environmentId: inviter, urls } }, records);
        return current === undefined
          ? [...stored, next]
          : stored.map((membership) => (membership.cluster === cluster ? next : membership));
      });
      problems.delete(cluster);
      // The device is in; what goes wrong reaching a member from here shows on that member.
      yield* syncAll(cluster, { reconnect: true }).pipe(Effect.ignore);
      return cluster;
    },
  );

  /** Sent before the membership goes: once this device has left, nobody takes its sync. */
  const announceLeaving = Effect.fn("clientRuntime.cluster.announceLeaving")(function* (
    membership: StoredClusterMembership,
  ) {
    const view = viewOf(membership);
    const self = selfIn(membership, view);
    if (self === undefined) return;
    const { signer, key } = yield* deviceSigner;
    if (key !== membership.member) return;
    const cluster = membership.cluster;
    const at = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
    const leaving = yield* Effect.forEach(self.admissions, (admission) =>
      signClusterRecord(signer, {
        t: "revoke",
        cluster,
        via: admission,
        target: admission,
        keep: [],
        at,
      } satisfies ClusterRevocation),
    );
    const records = [...chainOf(view, self), ...leaving];
    yield* Effect.forEach(
      targetsOf(membership, view),
      (target) =>
        Effect.gen(function* () {
          const name = target.member.label;
          const reachedAt = yield* reach(
            target.urls,
            target.environmentId,
            memberUnreachable(name),
          );
          const { request } = yield* signedRequest<ClusterSyncRequest>(
            signer,
            cluster,
            target.environmentId,
            { t: "sync" },
          );
          yield* ask(name, reachedAt, (api) =>
            api.sync({ payload: { request, have: [], records } }),
          );
        }).pipe(Effect.ignore),
      { concurrency: PEER_CONCURRENCY, discard: true },
    );
  });

  const leave: DeviceClusters["Service"]["leave"] = Effect.fn("clientRuntime.cluster.leave")(
    function* (cluster) {
      const membership = (yield* readAll).find((each) => each.cluster === cluster);
      if (membership === undefined) return;
      yield* announceLeaving(membership).pipe(
        Effect.timeoutOption(LEAVE_ANNOUNCE_TIMEOUT),
        Effect.ignore,
      );
      const saved = yield* SubscriptionRef.get(registry.entries);
      yield* Effect.forEach(
        membership.added.filter((environmentId) => saved.has(environmentId)),
        (environmentId) =>
          registry.remove(environmentId).pipe(
            Effect.catchTags({
              EnvironmentNotRegisteredError: () => Effect.void,
              PlatformEnvironmentRemovalError: () => Effect.void,
            }),
            Effect.mapError(
              (cause) =>
                new DeviceClusterError({ reason: "storage", ...messageFromError(cause), cause }),
            ),
          ),
        { discard: true },
      );
      problems.delete(cluster);
      const remaining = yield* update((stored) =>
        stored.filter((each) => each.cluster !== cluster),
      );
      // Another cluster this device is in may serve an environment just removed.
      if (remaining.length > 0) {
        yield* syncAll(undefined, { reconnect: false }).pipe(Effect.ignore, Effect.forkIn(scope));
      }
    },
  );

  yield* Stream.merge(SubscriptionRef.changes(registry.entries), store.changes).pipe(
    Stream.runForEach(() => Effect.ignore(readAll)),
    Effect.forkScoped,
  );
  const poll = Effect.sleep(options.startDelay ?? "3 seconds").pipe(
    Effect.andThen(
      syncAll(undefined, { reconnect: false }).pipe(
        Effect.ignore,
        Effect.andThen(Effect.sleep(options.syncInterval ?? "5 minutes")),
        Effect.forever,
      ),
    ),
  );
  yield* SubscriptionRef.changes(state).pipe(
    Stream.map(({ clusters }) => clusters.some((cluster) => cluster.standing === "member")),
    Stream.changes,
    Stream.switchMap((active) => (active ? Stream.fromEffect(poll) : Stream.empty)),
    Stream.runDrain,
    Effect.forkScoped,
  );

  return DeviceClusters.of({
    state,
    join,
    sync: Effect.fn("clientRuntime.cluster.sync")((cluster) =>
      syncAll(cluster, { reconnect: true }),
    ),
    leave,
  });
});

const layerWithOptions = (options: DeviceClustersOptions) =>
  Layer.effect(DeviceClusters, make(options));

export const layer = layerWithOptions({});
