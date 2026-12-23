import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ClusterAdmission,
  ClusterId,
  type ClusterJoinInput,
  type ClusterJoinResult,
  type ClusterMemberKey,
  type ClusterMemberKind,
  type ClusterMemberReport,
  type ClusterReach,
  type ClusterRecordId,
  type ClusterRecordPayload,
  ClusterRequestRefused,
  type ClusterSignedRecord,
  ClusterStatusReport,
  type ClusterSyncInput,
  type ClusterSyncResult,
} from "@t3tools/contracts/cluster";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import type { PeerLinkError } from "@t3tools/contracts/peerLink";
import {
  clusterChainOf,
  clusterIdOf,
  type ClusterMember,
  clusterMemberKeyOf,
  clusterRecordIdOf,
  clusterRecordsSignedVia,
  type ClusterSigner,
  type ClusterView,
  decodeClusterInvite,
  encodeClusterInvite,
  evaluateCluster,
  fitClusterStatusReport,
  generateClusterPrivateKey,
  narrowerClusterAccess,
  readClusterExchangeGrant,
  readClusterRecord,
  readClusterRequest,
  signClusterRecord,
  softwareClusterSigner,
  type VerifiedClusterRecord,
  type VerifiedClusterRequest,
} from "@t3tools/shared/cluster";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ClusterTables from "./ClusterTables.ts";

const ClusterApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.cluster)
  .annotateMerge(EnvironmentHttpApi.annotations);

const MEMBER_KEY_SECRET = "cluster-member-key";
const MAX_RECORDS = 4096;
/** A request older than this fails its time check, so its `jti` no longer needs remembering. */
const NONCE_MAX_AGE_SECONDS = 900;
/** A cluster's link is made again this long before its token expires. */
const RENEW_BEFORE = Duration.days(3);
const DEFAULT_INVITE_TTL = Duration.hours(1);
/** The prefix the fleet file's links keep their tokens under. */
const FLEET_LINK_SECRET_PREFIX = "managed-peer-link-";

export class ClusterError extends Schema.TaggedError<ClusterError>()("ClusterError", {
  reason: Schema.Literals([
    "storage",
    "unknown_cluster",
    "not_a_member",
    "not_allowed",
    "invalid_invite",
    "already_a_member",
    "unknown_member",
    "unreachable",
    "refused",
  ]),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/** Where another member answers, as an invitation gave it, until that member's own route arrives. */
const ClusterSeed = Schema.Struct({
  environmentId: EnvironmentId,
  urls: Schema.Array(Schema.String),
});
const SeedsJson = Schema.fromJsonString(Schema.Array(ClusterSeed));
const UrlsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeSeeds = Schema.decodeEffect(SeedsJson);
const encodeSeeds = Schema.encodeEffect(SeedsJson);
const decodeUrls = Schema.decodeOption(UrlsJson);
const encodeUrls = Schema.encodeEffect(UrlsJson);
const ReportJson = Schema.fromJsonString(ClusterStatusReport);
const decodeReport = Schema.decodeOption(ReportJson);
const encodeReport = Schema.encodeEffect(ReportJson);
const isAccess = Schema.is(AuthMcpClientAccess);
const isRefused = Schema.is(ClusterRequestRefused);

export interface ClusterMembership {
  readonly cluster: ClusterId;
  readonly name: string;
  /** Whether this environment holds the key that created the cluster. */
  readonly holdsCreatingKey: boolean;
  /** The most a member's link may be given here. */
  readonly offer: AuthMcpClientAccess;
  /** Addresses to announce in place of the ones this environment finds for itself. */
  readonly advertise: ReadonlyArray<string> | undefined;
  /** Whether a clusters file owns this membership. */
  readonly managed: boolean;
  /** The cluster whose share put this environment here, providing only. */
  readonly sharedFrom: ClusterId | undefined;
  readonly joinedAt: DateTime.Utc;
  readonly lastSyncedAt: DateTime.Utc | undefined;
}

export interface ClusterSummary extends ClusterMembership {
  /** This environment as the cluster sees it. Absent once its membership ended. */
  readonly self: ClusterMember | undefined;
  readonly members: ReadonlyArray<ClusterMember>;
  /** The clusters whose members this cluster's servers let in. */
  readonly sharedWith: ReadonlyArray<{ readonly cluster: ClusterId; readonly name: string }>;
}

export interface ClusterInviteInput {
  readonly cluster: ClusterId;
  /** Leave out to let either a server or a client use it. */
  readonly kind?: ClusterMemberKind | undefined;
  readonly serve: boolean;
  readonly reach: boolean;
  readonly admit: boolean;
  readonly access: AuthMcpClientAccess;
  readonly label?: string | undefined;
  readonly ttl?: Duration.Duration | undefined;
  /** How many machines may use it. Leave out for one; `null` for any number until it expires. */
  readonly uses?: number | null | undefined;
}

export interface ClusterInviteSummary {
  readonly inviteId: string;
  readonly kind: ClusterMemberKind | undefined;
  readonly serve: boolean;
  readonly reach: boolean;
  readonly admit: boolean;
  readonly access: AuthMcpClientAccess;
  /** Absent when any number of members may use it. */
  readonly usesLeft: number | undefined;
  readonly expiresAt: DateTime.Utc;
}

export interface ClusterJoinOptions {
  readonly invite: string;
  /** Let the cluster's members in without getting access to them. */
  readonly provideOnly?: boolean | undefined;
  /** Get access to the cluster's members without letting them in. */
  readonly reachOnly?: boolean | undefined;
  readonly offer?: AuthMcpClientAccess | undefined;
  readonly advertise?: ReadonlyArray<string> | undefined;
  readonly managed?: boolean | undefined;
  readonly sharedFrom?: ClusterId | undefined;
}

export interface ClusterReconcileReport {
  readonly cluster: ClusterId;
  readonly name: string;
  readonly member: boolean;
  readonly synced: ReadonlyArray<EnvironmentId>;
  readonly linked: ReadonlyArray<EnvironmentId>;
  readonly unlinked: ReadonlyArray<EnvironmentId>;
  readonly failed: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  }>;
}

/** The addresses this environment can be reached at, for the route it announces to its clusters. */
export const AdvertisedUrls = Context.Reference<Effect.Effect<ReadonlyArray<string>>>(
  "t3/cluster/Clusters/AdvertisedUrls",
  { defaultValue: () => Effect.succeed([]) },
);

/**
 * This environment's trust clusters: the records it holds for each, its own membership, and
 * what it asks of other members. What it gives members that ask is in `ClusterAccess`.
 */
export class Clusters extends Context.Service<
  Clusters,
  {
    /** This environment's member key, the same in every cluster. */
    readonly memberKey: Effect.Effect<ClusterMemberKey, ClusterError>;
    readonly list: Effect.Effect<ReadonlyArray<ClusterSummary>, ClusterError>;
    readonly get: (cluster: ClusterId) => Effect.Effect<ClusterSummary, ClusterError>;
    readonly create: (input: {
      readonly name: string;
      readonly offer?: AuthMcpClientAccess | undefined;
      readonly advertise?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<ClusterSummary, ClusterError>;
    readonly invite: (
      input: ClusterInviteInput,
    ) => Effect.Effect<
      { readonly token: string; readonly inviteId: string; readonly expiresAt: DateTime.Utc },
      ClusterError
    >;
    /**
     * Lets another cluster's members reach this cluster's servers: every serving member joins
     * that cluster with `invite`, providing only. Nothing here is reached from there.
     */
    readonly share: (input: {
      readonly cluster: ClusterId;
      readonly invite: string;
    }) => Effect.Effect<{ readonly cluster: ClusterId; readonly name: string }, ClusterError>;
    /** Ends a share. The servers leave the other cluster as they hear of it. */
    readonly unshare: (input: {
      readonly cluster: ClusterId;
      /** The other cluster's id or name. */
      readonly with: string;
    }) => Effect.Effect<boolean, ClusterError>;
    /** The invitations made here that can still be used. Their secrets are not kept. */
    readonly invites: (
      cluster: ClusterId,
    ) => Effect.Effect<ReadonlyArray<ClusterInviteSummary>, ClusterError>;
    /** Ends an invitation. Members it already admitted stay. */
    readonly revokeInvite: (inviteId: string) => Effect.Effect<boolean, ClusterError>;
    readonly join: (input: ClusterJoinOptions) => Effect.Effect<ClusterSummary, ClusterError>;
    /** Ends this environment's membership, keeping the members it admitted, and forgets the cluster. */
    readonly leave: (cluster: ClusterId) => Effect.Effect<void, ClusterError>;
    /**
     * Ends a member's admissions. The members it admitted stay unless `distrust` is set, which
     * also cuts off everyone it let in.
     */
    readonly remove: (input: {
      readonly cluster: ClusterId;
      /** A member key, an environment id, or a label that names one member. */
      readonly member: string;
      readonly distrust: boolean;
    }) => Effect.Effect<ClusterMember, ClusterError>;
    /**
     * The members' latest status reports, this environment's own first. They are what each member
     * says it holds, shown to people and never acted on.
     */
    readonly reports: (
      cluster: ClusterId,
    ) => Effect.Effect<ReadonlyArray<ClusterMemberReport>, ClusterError>;
    readonly configure: (input: {
      readonly cluster: ClusterId;
      readonly offer?: AuthMcpClientAccess | undefined;
      readonly advertise?: ReadonlyArray<string> | null | undefined;
    }) => Effect.Effect<void, ClusterError>;
    readonly answerJoin: (
      input: ClusterJoinInput,
    ) => Effect.Effect<ClusterJoinResult, ClusterRequestRefused | ClusterError>;
    readonly answerSync: (
      input: ClusterSyncInput,
    ) => Effect.Effect<ClusterSyncResult, ClusterRequestRefused | ClusterError>;
    /**
     * Checks a signed request addressed here and takes in the records sent with it. Fails unless
     * this environment is in the cluster and has not seen the request before.
     */
    readonly admitRequest: (
      request: string,
      records: ReadonlyArray<string>,
    ) => Effect.Effect<
      {
        readonly request: VerifiedClusterRequest;
        readonly membership: ClusterMembership;
        readonly view: ClusterView;
        /** For a signer whose membership ended: the removals that ended it, with their proof. */
        readonly removals: ReadonlyArray<ClusterSignedRecord>;
      },
      ClusterRequestRefused | ClusterError
    >;
    /** Signs with this environment's member key. */
    readonly sign: (payload: unknown) => Effect.Effect<ClusterSignedRecord, ClusterError>;
    /** Exchanges records with the other members, announces this one's route, and keeps its links. */
    readonly reconcile: Effect.Effect<ReadonlyArray<ClusterReconcileReport>, ClusterError>;
    /** Changes whenever what is stored does, including by a command run beside the server. */
    readonly fingerprint: Effect.Effect<string, ClusterError>;
  }
>()("t3/cluster/Clusters") {}

interface MembershipRow {
  readonly cluster_id: string;
  readonly name: string;
  readonly root_secret_name: string | null;
  readonly seeds_json: string;
  readonly advertise_json: string | null;
  readonly offer_access: string;
  readonly managed: number;
  readonly shared_from: string | null;
  readonly allow_serve: number;
  readonly allow_reach: number;
  readonly allow_admit: number;
  readonly route_seq: number;
  readonly joined_at: string;
  readonly last_synced_at: string | null;
}

interface InviteRow {
  readonly invite_id: string;
  readonly kind: string | null;
  readonly serve: number;
  readonly reach: number;
  readonly admit: number;
  readonly access: string;
  readonly label: string | null;
  readonly uses_left?: number | null;
  readonly expires_at?: string;
}

const failStorage = (cause: unknown) =>
  Effect.logWarning("Trust cluster storage failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new ClusterError({
          reason: "storage",
          message: "Trust clusters could not be read or saved here. The server log has details.",
          cause,
        }),
      ),
    ),
  );

const refuse = (reason: ClusterRequestRefused["reason"], message: string) =>
  new ClusterRequestRefused({ reason, message });

const NOT_A_MEMBER = refuse("not_a_member", "This environment does not know you in that cluster.");

/** An access level as stored. One this version cannot read counts as the narrowest. */
const storedAccess = (value: string): AuthMcpClientAccess =>
  isAccess(value) ? value : "read-only";
const sameUrls = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((url, index) => url === right[index]);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ClusterTables.ensure.pipe(Effect.catch(failStorage));
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const http = yield* links.http;
  const advertisedUrls = yield* AdvertisedUrls;

  const urlsJson = (urls: ReadonlyArray<string> | null | undefined) =>
    urls === null || urls === undefined
      ? Effect.succeed(null)
      : encodeUrls(urls).pipe(Effect.catch(failStorage));

  const randomToken = (bytes: number) =>
    random.randomBytes(bytes).pipe(Effect.map(Base64Url.encode), Effect.orDie);

  const signerOf = (name: string) =>
    secrets
      .get(name)
      .pipe(Effect.catch(failStorage), Effect.map(Option.map((key) => softwareClusterSigner(key))));

  let loadedSigner: ClusterSigner | undefined;
  const signer = Effect.suspend(() =>
    loadedSigner !== undefined
      ? Effect.succeed(loadedSigner)
      : Effect.gen(function* () {
          const stored = yield* signerOf(MEMBER_KEY_SECRET);
          if (Option.isSome(stored)) return stored.value;
          // `create` refuses a name that exists, so two starts racing end up reading one key.
          yield* secrets.create(MEMBER_KEY_SECRET, generateClusterPrivateKey()).pipe(Effect.ignore);
          const created = yield* signerOf(MEMBER_KEY_SECRET);
          if (Option.isNone(created)) return yield* failStorage("The member key was not saved.");
          return created.value;
        }).pipe(Effect.tap((loaded) => Effect.sync(() => void (loadedSigner = loaded)))),
  );
  const memberKey = signer.pipe(Effect.map((own) => clusterMemberKeyOf(own.publicJwk)));
  const sign: Clusters["Service"]["sign"] = (payload) =>
    signer.pipe(Effect.flatMap((own) => signClusterRecord(own, payload)));

  const nowSeconds = DateTime.now.pipe(
    Effect.map((now) => Math.floor(now.epochMilliseconds / 1_000)),
  );

  // Signatures are checked once per record however often a cluster is worked out.
  const verified = new Map<ClusterRecordId, VerifiedClusterRecord>();
  const read = (record: string): Option.Option<VerifiedClusterRecord> => {
    const id = clusterRecordIdOf(record);
    const known = verified.get(id);
    if (known !== undefined) return Option.some(known);
    const fresh = readClusterRecord(record);
    if (Option.isSome(fresh)) {
      if (verified.size > MAX_RECORDS * 8) verified.clear();
      verified.set(id, fresh.value);
    }
    return fresh;
  };

  const toMembership = (row: MembershipRow): ClusterMembership => ({
    cluster: ClusterId.make(row.cluster_id),
    name: row.name,
    holdsCreatingKey: row.root_secret_name !== null,
    offer: storedAccess(row.offer_access),
    advertise:
      row.advertise_json === null
        ? undefined
        : Option.getOrUndefined(decodeUrls(row.advertise_json)),
    managed: row.managed === 1,
    sharedFrom: row.shared_from === null ? undefined : ClusterId.make(row.shared_from),
    joinedAt: DateTime.makeUnsafe(row.joined_at),
    lastSyncedAt: row.last_synced_at === null ? undefined : DateTime.makeUnsafe(row.last_synced_at),
  });

  const readMemberships = sql<MembershipRow>`
    SELECT * FROM cluster_memberships ORDER BY name, cluster_id
  `.pipe(Effect.catch(failStorage));

  const readMembership = (cluster: ClusterId) =>
    sql<MembershipRow>`
      SELECT * FROM cluster_memberships WHERE cluster_id = ${cluster}
    `.pipe(
      Effect.catch(failStorage),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
    );

  const requireMembership = (cluster: ClusterId) =>
    readMembership(cluster).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new ClusterError({
                reason: "unknown_cluster",
                message: "This environment is not in that cluster.",
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readRecords = (cluster: ClusterId) =>
    sql<{ readonly record: string }>`
      SELECT record FROM cluster_records WHERE cluster_id = ${cluster}
    `.pipe(
      Effect.catch(failStorage),
      Effect.map((rows) => rows.flatMap((row) => Option.toArray(read(row.record)))),
    );

  // A later admission signed elsewhere cannot expand what this machine agreed to do.
  const localView = (
    row: MembershipRow,
    view: ClusterView,
    key: ClusterMemberKey,
  ): ClusterView => ({
    ...view,
    members: view.members.map((member) =>
      member.key === key
        ? {
            ...member,
            serve: member.serve && row.allow_serve === 1,
            reach: member.reach && row.allow_reach === 1,
            admit: member.admit && row.allow_admit === 1,
          }
        : member,
    ),
  });

  const viewOf = Effect.fn("Clusters.viewOf")(function* (cluster: ClusterId) {
    const row = yield* requireMembership(cluster);
    const records = yield* readRecords(cluster);
    return localView(row, evaluateCluster(cluster, records), yield* memberKey);
  });

  /**
   * Takes in records, keeping exactly the ones that count. A record that stops counting, as when
   * the member that signed it is cut off, is dropped with the rest of what that member signed.
   */
  const merge = Effect.fn("Clusters.merge")(function* (
    cluster: ClusterId,
    incoming: ReadonlyArray<string>,
  ) {
    const existing = yield* readRecords(cluster);
    const held = new Set(existing.map((record) => record.id));
    const fresh = [...new Set(incoming)]
      .flatMap((record) => Option.toArray(read(record)))
      .filter((record) => record.payload.cluster === cluster && !held.has(record.id));
    const view = evaluateCluster(cluster, [...existing, ...fresh]);
    const add = fresh.filter((record) => view.accepted.has(record.id));
    const drop = existing.filter((record) => !view.accepted.has(record.id));
    if (add.length === 0 && drop.length === 0) {
      return { view: evaluateCluster(cluster, existing), records: existing };
    }
    if (existing.length + add.length - drop.length > MAX_RECORDS) {
      yield* Effect.logWarning("A trust cluster's records are over the limit; none were added", {
        cluster,
      });
      return { view: evaluateCluster(cluster, existing), records: existing };
    }
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const record of drop) {
            yield* sql`
              DELETE FROM cluster_records WHERE cluster_id = ${cluster} AND record_id = ${record.id}
            `;
          }
          for (const record of add) {
            yield* sql`
              INSERT INTO cluster_records (cluster_id, record_id, record)
              VALUES (${cluster}, ${record.id}, ${record.record})
              ON CONFLICT (cluster_id, record_id) DO NOTHING
            `;
          }
        }),
      )
      .pipe(Effect.catch(failStorage));
    const dropped = new Set(drop.map((record) => record.id));
    return {
      view,
      records: [...existing.filter((record) => !dropped.has(record.id)), ...add],
    };
  });

  const selfIn = (view: ClusterView) =>
    memberKey.pipe(Effect.map((key) => view.members.find((member) => member.key === key)));

  /** One of this environment's standing admissions that lets it admit, when it has one. */
  const admittingAdmission = (view: ClusterView, self: ClusterMember | undefined) =>
    self?.admit
      ? self.admissions.find((id) => view.admissions.get(id)?.record.payload.admit === true)
      : undefined;

  const summarize = Effect.fn("Clusters.summarize")(function* (row: MembershipRow) {
    const membership = toMembership(row);
    const view = yield* viewOf(membership.cluster);
    return {
      ...membership,
      name: view.name ?? membership.name,
      self: yield* selfIn(view),
      members: view.members,
      sharedWith: view.shares.map((share) => ({ cluster: share.to, name: share.name })),
    } satisfies ClusterSummary;
  });

  const list: Clusters["Service"]["list"] = readMemberships.pipe(
    Effect.flatMap(Effect.forEach(summarize)),
  );
  const get: Clusters["Service"]["get"] = (cluster) =>
    requireMembership(cluster).pipe(Effect.flatMap(summarize));

  const create: Clusters["Service"]["create"] = Effect.fn("Clusters.create")(function* (input) {
    const rootKey = generateClusterPrivateKey();
    const root = softwareClusterSigner(rootKey);
    const cluster = clusterIdOf(root.publicJwk);
    const self = yield* environment.getDescriptor;
    const at = yield* nowSeconds;
    const records = [
      yield* signClusterRecord(root, { t: "genesis", cluster, name: input.name, at }),
      yield* signClusterRecord(root, {
        t: "admit",
        cluster,
        subject: yield* memberKey,
        kind: "server",
        environmentId: self.environmentId,
        label: self.label,
        serve: true,
        reach: true,
        admit: true,
        access: "full-access",
        at,
      } satisfies ClusterAdmission),
    ];
    const rootSecretName = `cluster-root-${Hex.encode(yield* random.randomBytes(16).pipe(Effect.orDie))}`;
    yield* secrets.set(rootSecretName, rootKey).pipe(Effect.catch(failStorage));
    const advertise = yield* urlsJson(input.advertise);
    yield* sql`
      INSERT INTO cluster_memberships (
        cluster_id, name, root_secret_name, seeds_json, advertise_json, offer_access, managed,
        joined_at
      ) VALUES (
        ${cluster}, ${input.name}, ${rootSecretName}, '[]',
        ${advertise}, ${input.offer ?? "full-access"}, 0, ${DateTime.formatIso(yield* DateTime.now)}
      )
    `.pipe(Effect.catch(failStorage));
    yield* merge(cluster, records);
    return yield* get(cluster);
  });

  /**
   * The addresses this environment announces in a cluster. A command run beside the server
   * finds none itself, so it keeps the ones the server last announced.
   */
  const ownUrls = (membership: ClusterMembership, self: ClusterMember | undefined) =>
    membership.advertise !== undefined
      ? Effect.succeed(membership.advertise)
      : advertisedUrls.pipe(Effect.map((found) => (found.length > 0 ? found : (self?.urls ?? []))));

  const invite: Clusters["Service"]["invite"] = Effect.fn("Clusters.invite")(function* (input) {
    const membership = toMembership(yield* requireMembership(input.cluster));
    const view = yield* viewOf(input.cluster);
    const self = yield* selfIn(view);
    if (admittingAdmission(view, self) === undefined) {
      return yield* new ClusterError({
        reason: "not_allowed",
        message: "This environment may not admit members to that cluster.",
      });
    }
    if (input.kind === "client" && input.access !== "full-access") {
      return yield* new ClusterError({
        reason: "not_allowed",
        message:
          "Device invitations grant standard client access. Only machine links support access limits.",
      });
    }
    if (input.admit && (!input.reach || input.kind !== "server")) {
      return yield* new ClusterError({
        reason: "not_allowed",
        message: "Only a server that gets access may invite other members.",
      });
    }
    const urls = yield* ownUrls(membership, self);
    const [first, ...rest] = urls;
    if (first === undefined) {
      return yield* new ClusterError({
        reason: "unreachable",
        message:
          "This environment has not announced an address another machine could reach it at. Its server announces one shortly after it starts, when network access or Tailscale HTTPS is on; or give the address with --url.",
      });
    }
    const secret = yield* randomToken(24);
    const inviteId = yield* randomToken(9);
    const now = yield* DateTime.now;
    const expiresAt = DateTime.addDuration(now, input.ttl ?? DEFAULT_INVITE_TTL);
    yield* sql`
      INSERT INTO cluster_invites (
        invite_id, cluster_id, secret_hash, kind, serve, reach, admit, access, label, uses_left,
        expires_at, created_at
      ) VALUES (
        ${inviteId}, ${input.cluster}, ${clusterRecordIdOf(secret)}, ${input.kind ?? null},
        ${input.serve ? 1 : 0}, ${input.reach ? 1 : 0}, ${input.admit ? 1 : 0}, ${input.access},
        ${input.label ?? null}, ${input.uses === undefined ? 1 : input.uses},
        ${DateTime.formatIso(expiresAt)}, ${DateTime.formatIso(now)}
      )
    `.pipe(Effect.catch(failStorage));
    const descriptor = yield* environment.getDescriptor;
    return {
      inviteId,
      expiresAt,
      token: encodeClusterInvite({
        cluster: input.cluster,
        name: view.name ?? membership.name,
        inviter: descriptor.environmentId,
        ...(input.kind === "server" &&
        input.serve &&
        !input.reach &&
        !input.admit &&
        input.uses === null
          ? { forCluster: true as const }
          : {}),
        urls: [first, ...rest],
        secret,
      }),
    };
  });

  const invites: Clusters["Service"]["invites"] = Effect.fn("Clusters.invites")(
    function* (cluster) {
      yield* requireMembership(cluster);
      const rows = yield* sql<InviteRow>`
      SELECT invite_id, kind, serve, reach, admit, access, label, uses_left, expires_at
      FROM cluster_invites
      WHERE cluster_id = ${cluster}
        AND expires_at > ${DateTime.formatIso(yield* DateTime.now)}
        AND (uses_left IS NULL OR uses_left > 0)
      ORDER BY created_at
    `.pipe(Effect.catch(failStorage));
      return rows.map((row) => ({
        inviteId: row.invite_id,
        kind: row.kind === "server" || row.kind === "client" ? row.kind : undefined,
        serve: row.serve === 1,
        reach: row.reach === 1,
        admit: row.admit === 1,
        access: storedAccess(row.access),
        usesLeft: row.uses_left ?? undefined,
        expiresAt: DateTime.makeUnsafe(row.expires_at ?? 0),
      }));
    },
  );

  const revokeInvite: Clusters["Service"]["revokeInvite"] = (inviteId) =>
    sql<{ readonly invite_id: string }>`
      DELETE FROM cluster_invites WHERE invite_id = ${inviteId} RETURNING invite_id
    `.pipe(
      Effect.catch(failStorage),
      Effect.map((rows) => rows.length > 0),
    );

  /** Records a request's `jti`, failing when it was seen before. */
  const spendNonce = Effect.fn("Clusters.spendNonce")(function* (jti: string) {
    const now = yield* nowSeconds;
    yield* sql`DELETE FROM cluster_request_nonces WHERE seen_at < ${now - NONCE_MAX_AGE_SECONDS}`.pipe(
      Effect.catch(failStorage),
    );
    const inserted = yield* sql<{ readonly jti: string }>`
      INSERT INTO cluster_request_nonces (jti, seen_at) VALUES (${jti}, ${now})
      ON CONFLICT (jti) DO NOTHING RETURNING jti
    `.pipe(Effect.catch(failStorage));
    if (inserted.length === 0) {
      return yield* refuse("invalid_request", "That request was already used.");
    }
  });

  /**
   * Why a key's admission no longer counts: the removals of it, or of an admission it rests on
   * when that member was distrusted, each with the admissions that let its signer remove.
   */
  const removalsOf = (
    view: ClusterView,
    stored: ReadonlyArray<VerifiedClusterRecord>,
    offered: ReadonlyArray<string>,
    signer: ClusterMemberKey,
  ): ReadonlyArray<ClusterSignedRecord> => {
    const known = new Map(
      [...stored, ...offered.flatMap((record) => Option.toArray(read(record)))].map((record) => [
        record.id,
        record,
      ]),
    );
    const ended = new Set<ClusterRecordId>();
    for (const record of known.values()) {
      if (record.payload.t !== "admit" || record.payload.subject !== signer) continue;
      let next: ClusterRecordId | undefined = record.id;
      for (let hops = 0; next !== undefined && hops < 64; hops += 1) {
        if (view.admissions.get(next)?.active === false) ended.add(next);
        const payload: ClusterRecordPayload | undefined = known.get(next)?.payload;
        next = payload?.t === "admit" ? payload.via : undefined;
      }
    }
    const removals = stored.flatMap((record) =>
      record.payload.t === "revoke" && ended.has(record.payload.target) ? [record] : [],
    );
    const proof = removals.flatMap((removal) =>
      removal.payload.t === "revoke" && removal.payload.via !== undefined
        ? clusterChainOf(view, removal.payload.via)
        : [],
    );
    return [...new Set([...proof, ...removals.map((removal) => removal.record)])];
  };

  const admitRequest: Clusters["Service"]["admitRequest"] = Effect.fn("Clusters.admitRequest")(
    function* (text, records) {
      const self = yield* environment.getDescriptor;
      const request = readClusterRequest(text, {
        audience: self.environmentId,
        nowEpochSeconds: yield* nowSeconds,
      });
      if (Option.isNone(request)) {
        return yield* refuse(
          "invalid_request",
          "The request is not signed for this environment, or its time is off.",
        );
      }
      const row = yield* readMembership(request.value.payload.cluster);
      if (Option.isNone(row)) return yield* NOT_A_MEMBER;
      const merged = yield* merge(request.value.payload.cluster, records);
      const view = localView(row.value, merged.view, yield* memberKey);
      const { signer, payload } = request.value;
      const member = view.members.some((each) => each.key === signer);
      const removals =
        member || payload.t === "join"
          ? []
          : removalsOf(view, yield* readRecords(payload.cluster), records, signer);
      // Only a joiner is unknown here, and its invitation is what limits it.
      if (payload.t !== "join" && !member && removals.length === 0) return yield* NOT_A_MEMBER;
      if (payload.t !== "join") yield* spendNonce(`${signer}:${payload.jti}`);
      return { request: request.value, membership: toMembership(row.value), view, removals };
    },
  );

  const answerJoin: Clusters["Service"]["answerJoin"] = Effect.fn("Clusters.answerJoin")(
    function* (input) {
      const { request, view } = yield* admitRequest(input.request, []);
      const { payload } = request;
      if (payload.t !== "join") return yield* refuse("invalid_request", "Not a join request.");
      const cluster = payload.cluster;
      const self = yield* selfIn(view);
      const via = admittingAdmission(view, self);
      if (via === undefined) {
        return yield* refuse("unavailable", "This environment may not admit members.");
      }
      const serve = payload.kind === "server" && payload.serve;
      if (payload.kind === "server" && payload.environmentId === undefined) {
        return yield* refuse("invalid_request", "A server names the environment it hosts.");
      }
      const taken = view.members.find(
        (member) =>
          member.environmentId !== undefined &&
          member.environmentId === payload.environmentId &&
          member.key !== request.signer,
      );
      if (taken !== undefined) {
        return yield* refuse(
          "invite_rejected",
          "Another member already holds that environment in this cluster.",
        );
      }
      const now = yield* DateTime.now;
      // Spent in the same statement that checks it, so two machines cannot share one use.
      const spent = yield* sql<InviteRow>`
        UPDATE cluster_invites
        SET uses_left = CASE WHEN uses_left IS NULL THEN NULL ELSE uses_left - 1 END
        WHERE cluster_id = ${cluster}
          AND secret_hash = ${clusterRecordIdOf(payload.secret)}
          AND expires_at > ${DateTime.formatIso(now)}
          AND (uses_left IS NULL OR uses_left > 0)
          AND (kind IS NULL OR kind = ${payload.kind})
        RETURNING invite_id, kind, serve, reach, admit, access, label
      `.pipe(Effect.catch(failStorage));
      const granted = spent[0];
      if (granted === undefined) {
        return yield* refuse(
          "invite_rejected",
          "That invitation is unknown, used up, expired, or for another kind of member.",
        );
      }
      yield* spendNonce(`${request.signer}:${payload.jti}`);
      const reach = payload.reach && granted.reach === 1;
      const role = {
        serve: serve && granted.serve === 1,
        reach,
        admit: payload.kind === "server" && reach && payload.admit && granted.admit === 1,
      };
      if (!role.serve && !role.reach) {
        return yield* refuse("invite_rejected", "That invitation grants nothing that was asked.");
      }
      const admission = yield* sign({
        t: "admit",
        cluster,
        via,
        subject: request.signer,
        kind: payload.kind,
        ...(payload.kind === "server" && payload.environmentId !== undefined
          ? { environmentId: payload.environmentId }
          : {}),
        label: payload.label,
        ...role,
        access: storedAccess(granted.access),
        at: Math.floor(now.epochMilliseconds / 1_000),
      } satisfies ClusterAdmission);
      const merged = yield* merge(cluster, [admission]);
      yield* Effect.logInfo("Admitted a member to a trust cluster", {
        cluster,
        member: request.signer,
        label: payload.label,
        kind: payload.kind,
        ...role,
      });
      return { admission, records: merged.records.map((record) => record.record) };
    },
  );

  const keepReport = Effect.fn("Clusters.keepReport")(function* (
    cluster: ClusterId,
    member: ClusterMemberKey,
    report: ClusterStatusReport,
  ) {
    const json = yield* encodeReport(report).pipe(Effect.catch(failStorage));
    yield* sql`
      INSERT INTO cluster_member_reports (cluster_id, member_key, heard_at, report_json)
      VALUES (${cluster}, ${member}, ${yield* nowSeconds}, ${json})
      ON CONFLICT (cluster_id, member_key) DO UPDATE SET
        heard_at = excluded.heard_at, report_json = excluded.report_json
    `.pipe(Effect.catch(failStorage));
  });

  /** What this environment holds: its links, members' first, and how each was made. */
  const ownReport = Effect.fn("Clusters.ownReport")(function* (view: ClusterView) {
    const tokenNames = yield* links.tokenNames.pipe(
      Effect.mapError((error) => new ClusterError({ reason: "storage", message: error.message })),
    );
    const owned = new Map(
      (yield* readOwnedLinks).map((link) => [link.environment_id, link.secret_name]),
    );
    const members = new Set(view.members.flatMap((member) => member.environmentId ?? []));
    const now = yield* DateTime.now;
    const reaches: Array<ClusterReach> = [];
    for (const [environmentId, secretName] of tokenNames) {
      const stored = yield* links
        .get(environmentId)
        .pipe(Effect.option, Effect.map(Option.flatten));
      if (Option.isNone(stored) || !DateTime.isGreaterThan(stored.value.expiresAt, now)) continue;
      const link = stored.value;
      const usedAt = link.lastReachedAt ?? link.linkedAt;
      reaches.push({
        environmentId,
        ...(members.has(environmentId)
          ? {}
          : { label: link.label.slice(0, 120).trim() || environmentId.slice(0, 120) }),
        via:
          owned.get(environmentId) === secretName
            ? "cluster"
            : secretName.startsWith(FLEET_LINK_SECRET_PREFIX)
              ? "fleet"
              : "manual",
        usedAt: Math.floor(usedAt.epochMilliseconds / 1_000),
        expiresAt: Math.floor(link.expiresAt.epochMilliseconds / 1_000),
        ...(link.lastError === null ? {} : { failing: true as const }),
      });
    }
    reaches.sort(
      (left, right) =>
        Number(members.has(right.environmentId)) - Number(members.has(left.environmentId)) ||
        (left.environmentId < right.environmentId ? -1 : 1),
    );
    return fitClusterStatusReport({ at: Math.floor(now.epochMilliseconds / 1_000), reaches });
  });

  const reports: Clusters["Service"]["reports"] = Effect.fn("Clusters.reports")(
    function* (cluster) {
      const view = yield* viewOf(cluster);
      const key = yield* memberKey;
      const standing = new Set<string>(view.members.map((member) => member.key));
      const rows = yield* sql<{
        readonly member_key: string;
        readonly heard_at: number;
        readonly report_json: string;
      }>`
        SELECT member_key, heard_at, report_json FROM cluster_member_reports
        WHERE cluster_id = ${cluster}
      `.pipe(Effect.catch(failStorage));
      const heard = rows.flatMap((row) =>
        row.member_key === key || !standing.has(row.member_key)
          ? []
          : Option.toArray(decodeReport(row.report_json)).map((report): ClusterMemberReport => ({
              member: row.member_key as ClusterMemberKey,
              heardAt: row.heard_at,
              ...report,
            })),
      );
      if (!standing.has(key)) return heard;
      const own = yield* ownReport(view);
      return [{ member: key, heardAt: own.at, ...own }, ...heard];
    },
  );

  const answerSync: Clusters["Service"]["answerSync"] = Effect.fn("Clusters.answerSync")(
    function* (input) {
      const { request, removals } = yield* admitRequest(input.request, input.records);
      if (request.payload.t !== "sync") {
        return yield* refuse("invalid_request", "Not a sync request.");
      }
      // A removed member is told of its removal and nothing else, so it stops asking.
      if (removals.length > 0) return { records: removals, want: [] };
      if (request.payload.status !== undefined) {
        yield* keepReport(request.payload.cluster, request.signer, request.payload.status);
      }
      const records = yield* readRecords(request.payload.cluster);
      const held = new Set(records.map((record) => record.id));
      const theirs = new Set(input.have);
      return {
        records: records.filter((record) => !theirs.has(record.id)).map((record) => record.record),
        want: input.have.filter((id) => !held.has(id)),
      };
    },
  );

  const clientFor = (origin: string) =>
    HttpApiClient.make(ClusterApi, { baseUrl: origin }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );

  const fromPeer = <A, E, R>(effect: Effect.Effect<A, E, R>, name: string, origin: string) =>
    effect.pipe(
      Effect.timeout(PeerLinks.probeTimeout(origin)),
      Effect.mapError((error) =>
        isRefused(error)
          ? new ClusterError({ reason: "refused", message: `${name} refused: ${error.message}` })
          : new ClusterError({
              reason: "unreachable",
              message: `${name} did not answer the cluster request at ${origin}. It may run a T3 Code version from before trust clusters.`,
            }),
      ),
    );

  const reachMember = (urls: ReadonlyArray<string>, environmentId: EnvironmentId, name: string) =>
    links
      .reach(urls, environmentId, name)
      .pipe(
        Effect.mapError(
          (error: PeerLinkError) =>
            new ClusterError({ reason: "unreachable", message: error.message }),
        ),
      );

  const signedRequest = Effect.fn("Clusters.signedRequest")(function* (
    cluster: ClusterId,
    audience: EnvironmentId,
    body: Record<string, unknown>,
  ) {
    const jti = yield* randomToken(16);
    const request = yield* sign({ ...body, cluster, aud: audience, iat: yield* nowSeconds, jti });
    return { jti, request };
  });

  const join: Clusters["Service"]["join"] = Effect.fn("Clusters.join")(function* (input) {
    const invited = decodeClusterInvite(input.invite);
    if (Option.isNone(invited)) {
      return yield* new ClusterError({
        reason: "invalid_invite",
        message: "That is not a cluster invitation.",
      });
    }
    const { cluster, inviter, urls, secret, name } = invited.value;
    const key = yield* memberKey;
    const existing = yield* readMembership(cluster);
    if (Option.isSome(existing)) {
      const view = yield* viewOf(cluster);
      if (view.members.some((member) => member.key === key)) {
        return yield* new ClusterError({
          reason: "already_a_member",
          message: `This environment is already in ${view.name ?? name}.`,
        });
      }
    }
    const self = yield* environment.getDescriptor;
    const { primary } = yield* reachMember(urls, inviter, `the inviting member of ${name}`);
    const { request } = yield* signedRequest(cluster, inviter, {
      t: "join",
      secret,
      kind: "server",
      environmentId: self.environmentId,
      label: self.label,
      serve: input.reachOnly !== true,
      reach: input.provideOnly !== true,
      admit: input.provideOnly !== true,
    });
    const api = yield* clientFor(primary);
    const joined = yield* fromPeer(
      api.cluster.join({ payload: { request } }),
      `The inviting member of ${name}`,
      primary,
    );
    // The invitation names the cluster by its creating key, so the answer proves itself: this
    // environment's admission has to trace back to that key or the inviting member is not in it.
    const records = [joined.admission, ...joined.records];
    const admitted = evaluateCluster(
      cluster,
      records.flatMap((record) => Option.toArray(read(record))),
    );
    const accepted = admitted.members.find((member) => member.key === key);
    if (
      accepted?.kind !== "server" ||
      accepted.environmentId !== self.environmentId ||
      !accepted.admissions.includes(clusterRecordIdOf(joined.admission)) ||
      (input.reachOnly && accepted.serve) ||
      (input.provideOnly && (accepted.reach || accepted.admit))
    ) {
      return yield* new ClusterError({
        reason: "refused",
        message: `The answer did not admit this environment to ${name}.`,
      });
    }
    const seeds = yield* encodeSeeds([{ environmentId: inviter, urls }]).pipe(
      Effect.catch(failStorage),
    );
    const advertise = yield* urlsJson(input.advertise);
    yield* sql`
      INSERT INTO cluster_memberships (
        cluster_id, name, root_secret_name, seeds_json, advertise_json, offer_access, managed,
        shared_from, allow_serve, allow_reach, allow_admit, joined_at
      ) VALUES (
        ${cluster}, ${admitted.name ?? name}, NULL, ${seeds}, ${advertise},
        ${input.offer ?? "full-access"}, ${input.managed === true ? 1 : 0},
        ${input.sharedFrom ?? null}, ${accepted.serve ? 1 : 0}, ${accepted.reach ? 1 : 0},
        ${accepted.admit ? 1 : 0}, ${DateTime.formatIso(yield* DateTime.now)}
      )
      ON CONFLICT (cluster_id) DO UPDATE SET
        name = excluded.name,
        seeds_json = excluded.seeds_json,
        advertise_json = excluded.advertise_json,
        offer_access = excluded.offer_access,
        managed = excluded.managed,
        shared_from = excluded.shared_from,
        allow_serve = excluded.allow_serve,
        allow_reach = excluded.allow_reach,
        allow_admit = excluded.allow_admit
    `.pipe(Effect.catch(failStorage));
    yield* merge(cluster, records);
    return yield* get(cluster);
  });

  const configure: Clusters["Service"]["configure"] = Effect.fn("Clusters.configure")(
    function* (input) {
      yield* requireMembership(input.cluster);
      if (input.offer !== undefined) {
        yield* sql`
          UPDATE cluster_memberships SET offer_access = ${input.offer}
          WHERE cluster_id = ${input.cluster}
        `.pipe(Effect.catch(failStorage));
      }
      if (input.advertise !== undefined) {
        const advertise = yield* urlsJson(input.advertise);
        yield* sql`
          UPDATE cluster_memberships SET advertise_json = ${advertise}
          WHERE cluster_id = ${input.cluster}
        `.pipe(Effect.catch(failStorage));
      }
    },
  );

  /** The members to exchange records with: those that serve, at their routes or as invited. */
  const syncTargets = Effect.fn("Clusters.syncTargets")(function* (
    row: MembershipRow,
    view: ClusterView,
  ) {
    const key = yield* memberKey;
    const seeds = yield* decodeSeeds(row.seeds_json).pipe(Effect.orElseSucceed(() => []));
    const targets = new Map<EnvironmentId, { urls: ReadonlyArray<string>; label: string }>();
    for (const member of view.members) {
      if (member.key === key || !member.serve || member.environmentId === undefined) continue;
      const seeded = seeds.find((seed) => seed.environmentId === member.environmentId)?.urls ?? [];
      const urls = [...new Set([...member.urls, ...seeded])];
      if (urls.length > 0) targets.set(member.environmentId, { urls, label: member.label });
    }
    return targets;
  });

  const syncWith = Effect.fn("Clusters.syncWith")(function* (
    cluster: ClusterId,
    environmentId: EnvironmentId,
    target: { readonly urls: ReadonlyArray<string>; readonly label: string },
    chain: ReadonlyArray<ClusterSignedRecord>,
    status: ClusterStatusReport | undefined,
  ) {
    const { primary } = yield* reachMember(target.urls, environmentId, target.label);
    const api = yield* clientFor(primary);
    const exchange = Effect.fnUntraced(function* (
      offered: ReadonlyArray<ClusterSignedRecord>,
      report?: ClusterStatusReport,
    ) {
      const held = yield* readRecords(cluster);
      const { request } = yield* signedRequest(cluster, environmentId, {
        t: "sync",
        ...(report === undefined ? {} : { status: report }),
      });
      const answer = yield* fromPeer(
        api.cluster.sync({
          payload: { request, have: held.map((record) => record.id), records: offered },
        }),
        target.label,
        primary,
      );
      yield* merge(cluster, answer.records);
      return answer.want;
    });
    const wanted = new Set(yield* exchange(chain, status));
    if (wanted.size === 0) return;
    const held = yield* readRecords(cluster);
    yield* exchange(held.filter((record) => wanted.has(record.id)).map((record) => record.record));
  });

  interface OwnedLinkRow {
    readonly environment_id: string;
    readonly cluster_id: string;
    readonly secret_name: string;
    readonly offered_access: string;
  }

  const readOwnedLinks = sql<OwnedLinkRow>`SELECT * FROM cluster_peer_links`.pipe(
    Effect.catch(failStorage),
  );

  /** Gets a link to a serving member by asking it for one, and keeps it as the cluster's. */
  const linkTo = Effect.fn("Clusters.linkTo")(function* (
    cluster: ClusterId,
    self: ClusterMember,
    target: ClusterMember & { readonly environmentId: EnvironmentId },
    urls: ReadonlyArray<string>,
    chain: ReadonlyArray<ClusterSignedRecord>,
  ) {
    const { primary } = yield* reachMember(urls, target.environmentId, target.label);
    const { jti, request } = yield* signedRequest(cluster, target.environmentId, {
      t: "exchange",
      label: self.label,
      access: self.access,
    });
    const api = yield* clientFor(primary);
    const answer = yield* fromPeer(
      api.cluster.exchange({ payload: { request, records: chain } }),
      target.label,
      primary,
    );
    // Only the member asked can sign this, so an address that merely answers as its
    // environment never gets this environment's agents sent to it.
    const grant = readClusterExchangeGrant(answer.response, {
      signer: target.key,
      cluster,
      environmentId: target.environmentId,
      jti,
    });
    if (Option.isNone(grant) || grant.value.as !== "link") {
      return yield* new ClusterError({
        reason: "refused",
        message: `${target.label} did not answer the exchange as that member.`,
      });
    }
    yield* links
      .adopt({
        environmentId: target.environmentId,
        label: target.label,
        urls,
        access: grant.value.access,
        token: grant.value.token,
        expiresAt: DateTime.makeUnsafe(grant.value.expiresAt * 1_000),
      })
      .pipe(
        Effect.mapError(
          (error) => new ClusterError({ reason: "unreachable", message: error.message }),
        ),
      );
    const tokenName = (yield* links.tokenNames.pipe(
      Effect.mapError((error) => new ClusterError({ reason: "storage", message: error.message })),
    )).get(target.environmentId);
    if (tokenName === undefined) return;
    yield* sql`
      INSERT INTO cluster_peer_links (environment_id, cluster_id, secret_name, offered_access)
      VALUES (${target.environmentId}, ${cluster}, ${tokenName}, ${target.offer ?? "full-access"})
      ON CONFLICT (environment_id) DO UPDATE SET
        cluster_id = excluded.cluster_id, secret_name = excluded.secret_name,
        offered_access = excluded.offered_access
    `.pipe(Effect.catch(failStorage));
  });

  /** The cluster takes over a link the fleet file made, unless it would give less access. */
  const mayReplaceFleetLink = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    tokenName: string,
    self: ClusterMember,
    target: ClusterMember,
  ) {
    if (!tokenName.startsWith(FLEET_LINK_SECRET_PREFIX)) return false;
    const stored = yield* links.get(environmentId).pipe(Effect.option, Effect.map(Option.flatten));
    if (Option.isNone(stored)) return false;
    const granted = narrowerClusterAccess(self.access, target.offer ?? "full-access");
    return narrowerClusterAccess(granted, stored.value.access) === stored.value.access;
  });

  const reconcileOne = Effect.fn("Clusters.reconcileOne")(function* (row: MembershipRow) {
    const membership = toMembership(row);
    const cluster = membership.cluster;
    const key = yield* memberKey;
    const failed: Array<{ environmentId: EnvironmentId; message: string }> = [];
    const synced: Array<EnvironmentId> = [];
    const linked: Array<EnvironmentId> = [];
    const unlinked: Array<EnvironmentId> = [];

    let view = yield* viewOf(cluster);
    let self = view.members.find((member) => member.key === key);
    const admission = self?.admissions[0];

    if (self !== undefined && admission !== undefined && self.serve) {
      const urls = yield* ownUrls(membership, self);
      const descriptor = yield* environment.getDescriptor;
      if (
        !sameUrls(urls, self.urls) ||
        descriptor.label !== self.label ||
        self.offer !== membership.offer
      ) {
        const seq = Math.max(self.routeSeq, row.route_seq) + 1;
        const route = yield* sign({
          t: "route",
          cluster,
          via: admission,
          urls,
          label: descriptor.label,
          offer: membership.offer,
          seq,
        });
        yield* sql`
          UPDATE cluster_memberships SET route_seq = ${seq} WHERE cluster_id = ${cluster}
        `.pipe(Effect.catch(failStorage));
        yield* merge(cluster, [route]);
        view = yield* viewOf(cluster);
        self = view.members.find((member) => member.key === key);
      }
    }

    if (self !== undefined && admission !== undefined) {
      const chain = clusterChainOf(view, admission);
      const targets = yield* syncTargets(row, view);
      // A report that cannot be made still lets the records through.
      const status =
        targets.size === 0
          ? undefined
          : yield* ownReport(view).pipe(
              Effect.tapError((error) =>
                Effect.logWarning("Could not make this environment's cluster report", error),
              ),
              Effect.orElseSucceed(() => undefined),
            );
      yield* Effect.forEach(
        targets,
        ([environmentId, target]) =>
          syncWith(cluster, environmentId, target, chain, status).pipe(
            Effect.match({
              onSuccess: () => void synced.push(environmentId),
              onFailure: (error) => void failed.push({ environmentId, message: error.message }),
            }),
          ),
        { concurrency: 4, discard: true },
      );
      if (synced.length > 0) {
        yield* sql`
          UPDATE cluster_memberships SET last_synced_at = ${DateTime.formatIso(yield* DateTime.now)}
          WHERE cluster_id = ${cluster}
        `.pipe(Effect.catch(failStorage));
      }
      view = yield* viewOf(cluster);
      self = view.members.find((member) => member.key === key);
    }

    // The members this environment keeps a link to: every other one that serves, when it reaches.
    const wanted = new Map<
      EnvironmentId,
      ClusterMember & { readonly environmentId: EnvironmentId }
    >();
    if (self !== undefined && self.reach && links.disabled === undefined) {
      const hosts = new Map<EnvironmentId, number>();
      for (const member of view.members) {
        if (member.environmentId === undefined) continue;
        hosts.set(member.environmentId, (hosts.get(member.environmentId) ?? 0) + 1);
      }
      for (const member of view.members) {
        const { environmentId } = member;
        // Two members that claim one environment cannot both hold it, so neither is linked.
        if (
          member.key === key ||
          !member.serve ||
          environmentId === undefined ||
          hosts.get(environmentId) !== 1
        ) {
          continue;
        }
        wanted.set(environmentId, { ...member, environmentId });
      }
    }

    const owned = new Map(
      (yield* readOwnedLinks).map((link) => [EnvironmentId.make(link.environment_id), link]),
    );
    const tokenNames = yield* links.tokenNames.pipe(
      Effect.mapError((error) => new ClusterError({ reason: "storage", message: error.message })),
    );
    const forget = (environmentId: EnvironmentId) =>
      sql`DELETE FROM cluster_peer_links WHERE environment_id = ${environmentId}`.pipe(
        Effect.catch(failStorage),
      );
    for (const [environmentId, link] of owned) {
      // Made again by hand, or forgotten: it is no longer this cluster's to keep or remove.
      if (tokenNames.get(environmentId) !== link.secret_name) {
        yield* forget(environmentId);
        owned.delete(environmentId);
        continue;
      }
      if (link.cluster_id !== cluster || wanted.has(environmentId)) continue;
      yield* links.unlink(environmentId).pipe(Effect.ignore);
      yield* forget(environmentId);
      owned.delete(environmentId);
      unlinked.push(environmentId);
    }

    if (self !== undefined && admission !== undefined && wanted.size > 0) {
      const chain = clusterChainOf(view, admission);
      const targets = yield* syncTargets(row, view);
      const renewBy = DateTime.addDuration(yield* DateTime.now, RENEW_BEFORE);
      const current = self;
      yield* Effect.forEach(
        wanted,
        Effect.fnUntraced(function* ([environmentId, member]) {
          const urls = targets.get(environmentId)?.urls ?? [];
          if (urls.length === 0) return;
          const mine = owned.get(environmentId);
          // A link made by hand, or kept by another cluster, is left as it is.
          if (mine === undefined) {
            const tokenName = tokenNames.get(environmentId);
            if (
              tokenName !== undefined &&
              !(yield* mayReplaceFleetLink(environmentId, tokenName, current, member))
            ) {
              return;
            }
          } else if (mine.cluster_id !== cluster) {
            return;
          }
          if (mine !== undefined) {
            const stored = yield* links
              .get(environmentId)
              .pipe(Effect.option, Effect.map(Option.flatten));
            if (Option.isSome(stored)) {
              // A link keeps only the addresses that answered, so it is made again when none
              // of them is announced any more, when it is about to lapse, or when it last failed.
              const announced = new Set(urls.map((url) => URL.parse(url)?.origin ?? url));
              if (
                mine.offered_access === (member.offer ?? "full-access") &&
                DateTime.isGreaterThan(stored.value.expiresAt, renewBy) &&
                stored.value.urls.some((url) => announced.has(url)) &&
                stored.value.lastError === null
              ) {
                return;
              }
            }
          }
          yield* linkTo(cluster, current, member, urls, chain).pipe(
            Effect.match({
              onSuccess: () => void linked.push(environmentId),
              onFailure: (error) => void failed.push({ environmentId, message: error.message }),
            }),
          );
        }),
        { concurrency: 4, discard: true },
      );
    }

    return {
      cluster,
      name: view.name ?? membership.name,
      member: self !== undefined,
      synced,
      linked,
      unlinked,
      failed,
    } satisfies ClusterReconcileReport;
  });

  const fingerprint: Clusters["Service"]["fingerprint"] = sql<{ readonly print: string }>`
    SELECT
      (SELECT COUNT(*) FROM cluster_memberships) || ':' ||
      (SELECT COUNT(*) FROM cluster_records) || ':' ||
      (SELECT COALESCE(MAX(rowid), 0) FROM cluster_records) || ':' ||
      (SELECT COALESCE(GROUP_CONCAT(offer_access || COALESCE(advertise_json, ''), '|'), '')
        FROM cluster_memberships) AS print
  `.pipe(
    Effect.catch(failStorage),
    Effect.map((rows) => rows[0]?.print ?? ""),
  );

  /** Tells the members that serve about records just signed here; they pass them on. */
  const announce = (cluster: ClusterId) =>
    requireMembership(cluster).pipe(Effect.flatMap(reconcileOne), Effect.ignore({ log: true }));

  const dropCluster = Effect.fn("Clusters.dropCluster")(function* (row: MembershipRow) {
    const cluster = ClusterId.make(row.cluster_id);
    const tokenNames = yield* links.tokenNames.pipe(Effect.orElseSucceed(() => new Map()));
    for (const link of yield* readOwnedLinks) {
      if (link.cluster_id !== cluster) continue;
      const environmentId = EnvironmentId.make(link.environment_id);
      if (tokenNames.get(environmentId) === link.secret_name) {
        yield* links.unlink(environmentId).pipe(Effect.ignore);
      }
    }
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM cluster_peer_links WHERE cluster_id = ${cluster}`;
          yield* sql`DELETE FROM cluster_member_reports WHERE cluster_id = ${cluster}`;
          yield* sql`DELETE FROM cluster_invites WHERE cluster_id = ${cluster}`;
          yield* sql`DELETE FROM cluster_records WHERE cluster_id = ${cluster}`;
          yield* sql`DELETE FROM cluster_memberships WHERE cluster_id = ${cluster}`;
        }),
      )
      .pipe(Effect.catch(failStorage));
    if (row.root_secret_name !== null) {
      yield* secrets.remove(row.root_secret_name).pipe(Effect.ignore);
    }
  });

  const leave: Clusters["Service"]["leave"] = Effect.fn("Clusters.leave")(function* (cluster) {
    const row = yield* requireMembership(cluster);
    const records = yield* readRecords(cluster);
    const self = yield* selfIn(evaluateCluster(cluster, records));
    if (self !== undefined) {
      const at = yield* nowSeconds;
      const leaving = yield* Effect.forEach(self.admissions, (admission) =>
        sign({
          t: "revoke",
          cluster,
          via: admission,
          target: admission,
          keep: clusterRecordsSignedVia(records, admission),
          at,
        }),
      );
      // Sent before the records go: once this environment has left, nobody takes its sync.
      const view = evaluateCluster(cluster, records);
      const chain = self.admissions.flatMap((admission) => clusterChainOf(view, admission));
      const targets = yield* syncTargets(row, view);
      yield* Effect.forEach(
        targets,
        ([environmentId, target]) =>
          Effect.gen(function* () {
            const { primary } = yield* reachMember(target.urls, environmentId, target.label);
            const api = yield* clientFor(primary);
            const { request } = yield* signedRequest(cluster, environmentId, { t: "sync" });
            yield* fromPeer(
              api.cluster.sync({
                payload: { request, have: [], records: [...new Set([...chain, ...leaving])] },
              }),
              target.label,
              primary,
            );
          }).pipe(Effect.ignore),
        { concurrency: 4, discard: true },
      );
    }
    yield* dropCluster(row);
  });

  const remove: Clusters["Service"]["remove"] = Effect.fn("Clusters.remove")(function* (input) {
    const row = yield* requireMembership(input.cluster);
    const records = yield* readRecords(input.cluster);
    const view = localView(row, evaluateCluster(input.cluster, records), yield* memberKey);
    const self = yield* selfIn(view);
    const matches = view.members.filter(
      (member) =>
        member.key === input.member ||
        member.environmentId === input.member ||
        member.label === input.member,
    );
    const [target] = matches;
    if (target === undefined || matches.length > 1) {
      return yield* new ClusterError({
        reason: "unknown_member",
        message:
          matches.length > 1
            ? `More than one member is called ${input.member}. Name it by its key.`
            : `No member of that cluster is called ${input.member}.`,
      });
    }
    if (target.key === self?.key) {
      return yield* new ClusterError({
        reason: "not_allowed",
        message: "Leave the cluster to remove this environment from it.",
      });
    }
    const root =
      row.root_secret_name === null ? Option.none() : yield* signerOf(row.root_secret_name);
    const via = admittingAdmission(view, self);
    if (Option.isNone(root) && via === undefined) {
      return yield* new ClusterError({
        reason: "not_allowed",
        message: "This environment may not remove members from that cluster.",
      });
    }
    const at = yield* nowSeconds;
    const removals = yield* Effect.forEach(target.admissions, (admission) => {
      const body = {
        t: "revoke",
        cluster: input.cluster,
        target: admission,
        keep: input.distrust ? [] : clusterRecordsSignedVia(records, admission),
        at,
      };
      // The creating key's removal always counts; a member's counts only for one no closer to it.
      return Option.match(root, {
        onSome: (creating): Effect.Effect<ClusterSignedRecord, ClusterError> =>
          signClusterRecord(creating as ClusterSigner, body),
        onNone: () => sign({ ...body, via }),
      });
    });
    const merged = yield* merge(input.cluster, removals);
    if (merged.view.members.some((member) => member.key === target.key)) {
      // What was signed counted for nothing, so nothing is left behind in the records.
      return yield* new ClusterError({
        reason: "not_allowed",
        message: `${target.label} was admitted closer to the cluster's creating key than this environment, so only a member at least that close can remove it.`,
      });
    }
    yield* announce(input.cluster);
    return target;
  });

  /** Signs with the creating key when it is held here, and as an admitting member otherwise. */
  const signAsAdmin = Effect.fn("Clusters.signAsAdmin")(function* (
    row: MembershipRow,
    view: ClusterView,
    body: Record<string, unknown>,
  ) {
    const root =
      row.root_secret_name === null ? Option.none() : yield* signerOf(row.root_secret_name);
    if (Option.isSome(root)) return yield* signClusterRecord(root.value as ClusterSigner, body);
    const via = admittingAdmission(view, yield* selfIn(view));
    if (via === undefined) {
      return yield* new ClusterError({
        reason: "not_allowed",
        message: "This environment may not change who is in that cluster.",
      });
    }
    return yield* sign({ ...body, via });
  });

  const share: Clusters["Service"]["share"] = Effect.fn("Clusters.share")(function* (input) {
    const row = yield* requireMembership(input.cluster);
    const invited = decodeClusterInvite(input.invite);
    if (
      Option.isNone(invited) ||
      !invited.value.forCluster ||
      invited.value.cluster === input.cluster
    ) {
      return yield* new ClusterError({
        reason: "invalid_invite",
        message: "Give an invitation to the other cluster, made there with --for-cluster.",
      });
    }
    const view = yield* viewOf(input.cluster);
    const record = yield* signAsAdmin(row, view, {
      t: "share",
      cluster: input.cluster,
      to: invited.value.cluster,
      name: invited.value.name,
      invite: input.invite,
      at: yield* nowSeconds,
    });
    yield* merge(input.cluster, [record]);
    yield* announce(input.cluster);
    return { cluster: invited.value.cluster, name: invited.value.name };
  });

  const unshare: Clusters["Service"]["unshare"] = Effect.fn("Clusters.unshare")(function* (input) {
    const row = yield* requireMembership(input.cluster);
    const view = yield* viewOf(input.cluster);
    const ending = view.shares.filter(
      (shared) => shared.to === input.with || shared.name === input.with,
    );
    if (ending.length === 0) return false;
    const at = yield* nowSeconds;
    const removals = yield* Effect.forEach(ending, (shared) =>
      signAsAdmin(row, view, {
        t: "revoke",
        cluster: input.cluster,
        target: shared.id,
        keep: [],
        at,
      }),
    );
    yield* merge(input.cluster, removals);
    yield* announce(input.cluster);
    return true;
  });

  /**
   * Joins the clusters that a cluster this environment serves in is shared with, providing
   * only, and leaves the ones it was in for a share that has ended.
   */
  const followShares = Effect.fn("Clusters.followShares")(function* () {
    const rows = yield* readMemberships;
    if (rows.length === 0) return [];
    const key = yield* memberKey;
    const wanted = new Map<
      ClusterId,
      { readonly from: ClusterMembership; readonly invite: string }
    >();
    for (const row of rows) {
      // Sharing A with B never gives a third cluster B shares with access to A.
      if (row.shared_from !== null) continue;
      const from = ClusterId.make(row.cluster_id);
      const view = yield* viewOf(from);
      if (view.members.find((member) => member.key === key)?.serve !== true) continue;
      for (const shared of view.shares) {
        const invited = decodeClusterInvite(shared.invite);
        if (
          Option.isNone(invited) ||
          !invited.value.forCluster ||
          invited.value.cluster !== shared.to
        )
          continue;
        if (!wanted.has(shared.to))
          wanted.set(shared.to, { from: toMembership(row), invite: shared.invite });
      }
    }
    const held = new Map(rows.map((row) => [ClusterId.make(row.cluster_id), row]));
    const joined: Array<ClusterId> = [];
    for (const [to, { from, invite }] of wanted) {
      // In it already, by a share or on its own account. One that was removed stays removed.
      if (held.has(to)) continue;
      yield* join({
        invite,
        provideOnly: true,
        sharedFrom: from.cluster,
        offer: from.offer,
        advertise: from.advertise,
      }).pipe(
        Effect.match({
          onSuccess: () => void joined.push(to),
          onFailure: () => undefined,
        }),
      );
    }
    for (const row of rows) {
      const cluster = ClusterId.make(row.cluster_id);
      if (row.shared_from === null || wanted.has(cluster)) continue;
      yield* leave(cluster).pipe(Effect.ignore({ log: true }));
    }
    return joined;
  });

  const reconcile: Clusters["Service"]["reconcile"] = Effect.gen(function* () {
    const reports = yield* readMemberships.pipe(Effect.flatMap(Effect.forEach(reconcileOne)));
    // Shares are read after the exchange above, so one made elsewhere is acted on at once.
    const joined = new Set(yield* followShares());
    const rows = (yield* readMemberships).filter((row) =>
      joined.has(ClusterId.make(row.cluster_id)),
    );
    return [...reports, ...(yield* Effect.forEach(rows, reconcileOne))];
  }).pipe(Effect.withSpan("Clusters.reconcile"));

  return Clusters.of({
    share,
    unshare,
    memberKey,
    list,
    get,
    create,
    invite,
    invites,
    revokeInvite,
    join,
    leave,
    remove,
    reports,
    configure,
    answerJoin,
    answerSync,
    admitRequest,
    sign,
    reconcile,
    fingerprint,
  });
});

export const layer = Layer.effect(Clusters, make);
