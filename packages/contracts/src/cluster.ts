import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "./auth.ts";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A trust cluster's members learn of each other from signed records. Its id is the RFC 7638
 * thumbprint of the key that created it, so every record verifies back to the id an
 * invitation names. Only an invitation and a join put a machine in one.
 */
export const ClusterId = TrimmedNonEmptyString.pipe(Schema.brand("ClusterId"));
export type ClusterId = typeof ClusterId.Type;

/** The RFC 7638 thumbprint of a member's P-256 key. */
export const ClusterMemberKey = TrimmedNonEmptyString.pipe(Schema.brand("ClusterMemberKey"));
export type ClusterMemberKey = typeof ClusterMemberKey.Type;

/** The SHA-256 of a signed record's text, base64url. */
export const ClusterRecordId = TrimmedNonEmptyString.pipe(Schema.brand("ClusterRecordId"));
export type ClusterRecordId = typeof ClusterRecordId.Type;

/** A compact ES256 JWS whose header carries the signer's public key. */
export const ClusterSignedRecord = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  Schema.isMaxLength(16_384),
);
export type ClusterSignedRecord = typeof ClusterSignedRecord.Type;

export const ClusterPublicJwk = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Schema.String.check(Schema.isNonEmpty()),
  y: Schema.String.check(Schema.isNonEmpty()),
});
export type ClusterPublicJwk = typeof ClusterPublicJwk.Type;

/**
 * A server hosts an environment; a client is a device that drives environments. They are
 * admitted the same way and differ in what an exchange gives them: a server gets a link,
 * a client gets a paired session.
 */
export const ClusterMemberKind = Schema.Literals(["server", "client"]);
export type ClusterMemberKind = typeof ClusterMemberKind.Type;

const ClusterLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const EpochSeconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const memberRole = {
  /** Other members may reach this member's environment. Servers only. */
  serve: Schema.Boolean,
  /** This member may get access to the members that serve. */
  reach: Schema.Boolean,
  /** This member may admit and remove members. */
  admit: Schema.Boolean,
};

/** Names the cluster. Signed by the creating key; the latest one wins. */
export const ClusterGenesis = Schema.Struct({
  t: Schema.Literal("genesis"),
  cluster: ClusterId,
  name: ClusterLabel,
  at: EpochSeconds,
});
export type ClusterGenesis = typeof ClusterGenesis.Type;

export const ClusterAdmission = Schema.Struct({
  t: Schema.Literal("admit"),
  cluster: ClusterId,
  /** The signer's own admission. Absent only when the creating key signs. */
  via: Schema.optionalKey(ClusterRecordId),
  subject: ClusterMemberKey,
  kind: ClusterMemberKind,
  /** The environment a server member hosts. */
  environmentId: Schema.optionalKey(EnvironmentId),
  label: ClusterLabel,
  ...memberRole,
  /** The most a server member's link may be given by the members it reaches. */
  access: AuthMcpClientAccess,
  at: EpochSeconds,
});
export type ClusterAdmission = typeof ClusterAdmission.Type;

/**
 * Ends an admission. Records the removed member signed stop counting except those in `keep`,
 * so a member that leaves can keep the members it admitted and a distrusted one cannot.
 */
export const ClusterRevocation = Schema.Struct({
  t: Schema.Literal("revoke"),
  cluster: ClusterId,
  via: Schema.optionalKey(ClusterRecordId),
  target: ClusterRecordId,
  keep: Schema.Array(ClusterRecordId).check(Schema.isMaxLength(512)),
  at: EpochSeconds,
});
export type ClusterRevocation = typeof ClusterRevocation.Type;

/** Where a serving member answers, signed by that member. The highest `seq` wins. */
export const ClusterRoute = Schema.Struct({
  t: Schema.Literal("route"),
  cluster: ClusterId,
  via: ClusterRecordId,
  urls: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(512))).check(
    Schema.isMaxLength(16),
  ),
  label: ClusterLabel,
  seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offer: Schema.optionalKey(AuthMcpClientAccess),
});
export type ClusterRoute = typeof ClusterRoute.Type;

/**
 * Lets another cluster's members reach this cluster's servers and nothing the other way: each
 * serving member here joins the other cluster with `invite`, providing only. Signed by a member
 * that may admit, and ended by a revocation that targets it.
 */
export const ClusterShare = Schema.Struct({
  t: Schema.Literal("share"),
  cluster: ClusterId,
  via: Schema.optionalKey(ClusterRecordId),
  /** The cluster whose members are let in. */
  to: ClusterId,
  name: ClusterLabel,
  invite: TrimmedNonEmptyString.check(Schema.isMaxLength(8192)),
  at: EpochSeconds,
});
export type ClusterShare = typeof ClusterShare.Type;

export const ClusterRecordPayload = Schema.Union([
  ClusterGenesis,
  ClusterAdmission,
  ClusterRevocation,
  ClusterRoute,
  ClusterShare,
]);
export type ClusterRecordPayload = typeof ClusterRecordPayload.Type;

const signedRequest = {
  cluster: ClusterId,
  /** The environment asked. A request signed for another one is refused. */
  aud: EnvironmentId,
  iat: EpochSeconds,
  jti: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
};

/** A machine asks the inviting member to admit it. It may ask for less than the invitation allows. */
export const ClusterJoinRequest = Schema.Struct({
  t: Schema.Literal("join"),
  ...signedRequest,
  secret: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  kind: ClusterMemberKind,
  environmentId: Schema.optionalKey(EnvironmentId),
  label: ClusterLabel,
  ...memberRole,
});
export type ClusterJoinRequest = typeof ClusterJoinRequest.Type;

/**
 * How a member reaches another environment: through a cluster's membership, a link from the fleet
 * file, or a link or pairing made by hand.
 */
export const ClusterReachVia = Schema.Literals(["cluster", "fleet", "manual"]);
export type ClusterReachVia = typeof ClusterReachVia.Type;

export const ClusterReach = Schema.Struct({
  environmentId: EnvironmentId,
  /** What the reporter calls it, for an environment that is not a member. */
  label: Schema.optionalKey(ClusterLabel),
  via: ClusterReachVia,
  usedAt: Schema.optionalKey(EpochSeconds),
  expiresAt: Schema.optionalKey(EpochSeconds),
  /** The last attempt to use it failed. */
  failing: Schema.optionalKey(Schema.Literal(true)),
});
export type ClusterReach = typeof ClusterReach.Type;

export const CLUSTER_STATUS_MAX_REACHES = 48;

/**
 * What a member says it holds, sent with its syncs. Informational only: nothing is given or
 * refused on it, and a member that sends none is shown as unknown.
 */
export const ClusterStatusReport = Schema.Struct({
  at: EpochSeconds,
  reaches: Schema.Array(ClusterReach).check(Schema.isMaxLength(CLUSTER_STATUS_MAX_REACHES)),
});
export type ClusterStatusReport = typeof ClusterStatusReport.Type;

export const ClusterSyncRequest = Schema.Struct({
  t: Schema.Literal("sync"),
  ...signedRequest,
  status: Schema.optionalKey(ClusterStatusReport),
});
export type ClusterSyncRequest = typeof ClusterSyncRequest.Type;

/** A member asks a serving member for the access its membership carries. */
export const ClusterExchangeRequest = Schema.Struct({
  t: Schema.Literal("exchange"),
  ...signedRequest,
  /** What this member is called in the serving member's Sharing & access. */
  label: ClusterLabel,
  /** A server asks for a link at this access; the serving member may give less. */
  access: Schema.optionalKey(AuthMcpClientAccess),
});
export type ClusterExchangeRequest = typeof ClusterExchangeRequest.Type;

export const ClusterRequestPayload = Schema.Union([
  ClusterJoinRequest,
  ClusterSyncRequest,
  ClusterExchangeRequest,
]);
export type ClusterRequestPayload = typeof ClusterRequestPayload.Type;

/**
 * What a serving member gives in an exchange, signed by its member key so the asker knows the
 * environment it reached holds that membership before using the credential.
 */
export const ClusterExchangeGrant = Schema.Struct({
  t: Schema.Literal("exchanged"),
  cluster: ClusterId,
  /** The `jti` of the request answered. */
  re: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  grant: Schema.Union([
    /** A pairing credential only the asking client's own proof key can redeem. */
    Schema.Struct({
      as: Schema.Literal("client"),
      credential: TrimmedNonEmptyString,
      expiresAt: EpochSeconds,
    }),
    /** A link's session token, as linking by hand would have stored. */
    Schema.Struct({
      as: Schema.Literal("link"),
      token: TrimmedNonEmptyString,
      access: AuthMcpClientAccess,
      expiresAt: EpochSeconds,
    }),
  ]),
});
export type ClusterExchangeGrant = typeof ClusterExchangeGrant.Type;

export const ClusterJoinInput = Schema.Struct({ request: ClusterSignedRecord });
export type ClusterJoinInput = typeof ClusterJoinInput.Type;

const ClusterRecords = Schema.Array(ClusterSignedRecord).check(Schema.isMaxLength(4096));

export const ClusterJoinResult = Schema.Struct({
  admission: ClusterSignedRecord,
  records: ClusterRecords,
});
export type ClusterJoinResult = typeof ClusterJoinResult.Type;

export const ClusterSyncInput = Schema.Struct({
  request: ClusterSignedRecord,
  /** Every record the asker holds, so the answer carries only the ones it lacks. */
  have: Schema.Array(ClusterRecordId).check(Schema.isMaxLength(4096)),
  /** Records the asker offers. It always sends its own admission and what that rests on. */
  records: ClusterRecords,
});
export type ClusterSyncInput = typeof ClusterSyncInput.Type;

export const ClusterSyncResult = Schema.Struct({
  records: ClusterRecords,
  /** Records in `have` this member lacks. The asker sends them in another sync. */
  want: Schema.Array(ClusterRecordId),
});
export type ClusterSyncResult = typeof ClusterSyncResult.Type;

export const ClusterExchangeInput = Schema.Struct({
  request: ClusterSignedRecord,
  records: ClusterRecords,
});
export type ClusterExchangeInput = typeof ClusterExchangeInput.Type;

export const ClusterExchangeResult = Schema.Struct({ response: ClusterSignedRecord });
export type ClusterExchangeResult = typeof ClusterExchangeResult.Type;

/** Why a member refused a cluster request. A caller it does not know learns only `not_a_member`. */
export const ClusterRefusalReason = Schema.Literals([
  /** The request was malformed, badly signed, for another environment, too old, or replayed. */
  "invalid_request",
  /** Not in that cluster here, or the asker is not a member of it. */
  "not_a_member",
  "invite_rejected",
  /** The asker's membership does not carry what it asked for. */
  "not_allowed",
  /** This member does not serve, or a policy here switches the access off. */
  "unavailable",
]);
export type ClusterRefusalReason = typeof ClusterRefusalReason.Type;

export class ClusterRequestRefused extends Schema.TaggedError<ClusterRequestRefused>()(
  "ClusterRequestRefused",
  {
    reason: ClusterRefusalReason,
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

export const CLUSTER_INVITE_PREFIX = "t3cluster1.";

/** What an invitation carries: which cluster, where the inviting member answers, and its secret. */
export const ClusterInvite = Schema.Struct({
  cluster: ClusterId,
  name: ClusterLabel,
  /** The inviting member, which is the only one that can redeem the secret. */
  inviter: EnvironmentId,
  /** A reusable, provide-only invitation suitable for distribution to a whole cluster. */
  forCluster: Schema.optionalKey(Schema.Literal(true)),
  urls: Schema.NonEmptyArray(TrimmedNonEmptyString.check(Schema.isMaxLength(512))).check(
    Schema.isMaxLength(16),
  ),
  secret: TrimmedNonEmptyString,
});
export type ClusterInvite = typeof ClusterInvite.Type;

/** A member of a cluster as the environment asked sees it. */
export const ClusterMemberInfo = Schema.Struct({
  key: ClusterMemberKey,
  kind: ClusterMemberKind,
  environmentId: Schema.optionalKey(EnvironmentId),
  label: Schema.String,
  ...memberRole,
  access: AuthMcpClientAccess,
  urls: Schema.Array(Schema.String),
  /** Whether this is the environment that answered. */
  self: Schema.Boolean,
});
export type ClusterMemberInfo = typeof ClusterMemberInfo.Type;

/** A member's latest status report as the environment asked holds it. */
export const ClusterMemberReport = Schema.Struct({
  member: ClusterMemberKey,
  /** When the environment asked last heard from the member. */
  heardAt: EpochSeconds,
  ...ClusterStatusReport.fields,
});
export type ClusterMemberReport = typeof ClusterMemberReport.Type;

/** One of an environment's trust clusters, for the client that manages it. */
export const ClusterInfo = Schema.Struct({
  cluster: ClusterId,
  name: Schema.String,
  /** `ended` once the environment was removed from the cluster and has heard of it. */
  standing: Schema.Literals(["member", "ended"]),
  /** Whether the environment may invite, remove and share. */
  canAdmit: Schema.Boolean,
  holdsCreatingKey: Schema.Boolean,
  /** The most a member's agents may do on this environment. */
  offer: AuthMcpClientAccess,
  /** The addresses it announces in place of the ones its server finds. */
  urls: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Whether the environment's clusters file owns the membership. */
  managed: Schema.Boolean,
  /** The cluster whose share put the environment in this one, providing only. */
  sharedFrom: Schema.optionalKey(ClusterId),
  /** The clusters whose members this cluster's servers let in. */
  sharedWith: Schema.Array(Schema.Struct({ cluster: ClusterId, name: Schema.String })),
  members: Schema.Array(ClusterMemberInfo),
  joinedAt: Schema.DateTimeUtc,
  lastSyncedAt: Schema.optionalKey(Schema.DateTimeUtc),
  /** The members' latest reports, this environment's own included. Absent from older servers. */
  reports: Schema.optionalKey(Schema.Array(ClusterMemberReport)),
});
export type ClusterInfo = typeof ClusterInfo.Type;

/** How a server stands in a cluster: both ways, let in only, or letting in only. */
export const ClusterServerRole = Schema.Literals(["both", "provideOnly", "reachOnly"]);
export type ClusterServerRole = typeof ClusterServerRole.Type;

export const ClusterCreateInput = Schema.Struct({
  name: ClusterLabel,
  offer: Schema.optionalKey(AuthMcpClientAccess),
});
export type ClusterCreateInput = typeof ClusterCreateInput.Type;

export const ClusterInviteCreateInput = Schema.Struct({
  cluster: ClusterId,
  /**
   * Who it is for: a machine that hosts an environment, a device that runs the app, or another
   * cluster that shares its servers with this one.
   */
  for: Schema.Literals(["server", "client", "cluster"]),
  /** A server's role. Ignored for the others. */
  role: Schema.optionalKey(ClusterServerRole),
  /** Whether the new server may invite and remove members. */
  admit: Schema.optionalKey(Schema.Boolean),
  access: Schema.optionalKey(AuthMcpClientAccess),
  /** Any number of members may use it until it expires. Always so for a cluster's. */
  reusable: Schema.optionalKey(Schema.Boolean),
  ttlSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 366 * 86_400 })),
  ),
});
export type ClusterInviteCreateInput = typeof ClusterInviteCreateInput.Type;

/** A new invitation. `token` is a secret and is shown once: it is not kept. */
export const ClusterInviteCreated = Schema.Struct({
  inviteId: TrimmedNonEmptyString,
  token: TrimmedNonEmptyString,
  expiresAt: Schema.DateTimeUtc,
});
export type ClusterInviteCreated = typeof ClusterInviteCreated.Type;

export const ClusterInviteInfo = Schema.Struct({
  inviteId: TrimmedNonEmptyString,
  kind: Schema.optionalKey(ClusterMemberKind),
  ...memberRole,
  access: AuthMcpClientAccess,
  /** Absent when any number of members may use it. */
  usesLeft: Schema.optionalKey(Schema.Int),
  expiresAt: Schema.DateTimeUtc,
});
export type ClusterInviteInfo = typeof ClusterInviteInfo.Type;

/** Joins the environment asked, not the device asking. */
export const ClusterEnvironmentJoinInput = Schema.Struct({
  invite: TrimmedNonEmptyString.check(Schema.isMaxLength(8192)),
  role: Schema.optionalKey(ClusterServerRole),
  offer: Schema.optionalKey(AuthMcpClientAccess),
});
export type ClusterEnvironmentJoinInput = typeof ClusterEnvironmentJoinInput.Type;

export const ClusterRemoveMemberInput = Schema.Struct({
  cluster: ClusterId,
  member: ClusterMemberKey,
  /** Also remove every member it admitted. */
  distrust: Schema.Boolean,
});
export type ClusterRemoveMemberInput = typeof ClusterRemoveMemberInput.Type;

export const ClusterShareInput = Schema.Struct({
  cluster: ClusterId,
  /** An invitation the other cluster made for a cluster. */
  invite: TrimmedNonEmptyString.check(Schema.isMaxLength(8192)),
});
export type ClusterShareInput = typeof ClusterShareInput.Type;

export const ClusterUnshareInput = Schema.Struct({ cluster: ClusterId, with: ClusterId });
export type ClusterUnshareInput = typeof ClusterUnshareInput.Type;

export const ClusterConfigureInput = Schema.Struct({
  cluster: ClusterId,
  offer: Schema.optionalKey(AuthMcpClientAccess),
  /** `null` goes back to the addresses the server finds. */
  urls: Schema.optionalKey(Schema.NullOr(Schema.Array(TrimmedNonEmptyString))),
});
export type ClusterConfigureInput = typeof ClusterConfigureInput.Type;

/** Why managing an environment's clusters failed, in words a user can act on. */
export class ClusterManageError extends Schema.TaggedError<ClusterManageError>()(
  "ClusterManageError",
  {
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
  },
) {}
