import { p256 } from "@noble/curves/nist";
import { sha256 } from "@noble/hashes/sha2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CLUSTER_INVITE_PREFIX,
  type ClusterAdmission,
  ClusterExchangeGrant,
  type ClusterGenesis,
  ClusterId,
  ClusterInvite,
  ClusterMemberKey,
  type ClusterMemberKind,
  ClusterPublicJwk,
  ClusterRecordId,
  ClusterRecordPayload,
  ClusterRequestPayload,
  type ClusterRevocation,
  type ClusterRoute,
  type ClusterShare,
  type ClusterSignedRecord,
  CLUSTER_STATUS_MAX_REACHES,
  type ClusterStatusReport,
} from "@t3tools/contracts/cluster";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { computeDpopJwkThumbprint } from "./dpop.ts";

const RECORD_TYP = "t3-cluster+jws";

/** How far a signed request's `iat` may sit from the answering member's clock. */
const CLUSTER_REQUEST_MAX_SKEW_SECONDS = 300;

/** A member's P-256 key. `sign` returns the raw `r‖s` ES256 signature over the bytes. */
export interface ClusterSigner<E = never> {
  readonly publicJwk: ClusterPublicJwk;
  readonly sign: (bytes: Uint8Array) => Effect.Effect<Uint8Array, E>;
}

export const clusterMemberKeyOf = (jwk: ClusterPublicJwk): ClusterMemberKey =>
  ClusterMemberKey.make(computeDpopJwkThumbprint(jwk));

export const clusterRecordIdOf = (record: string): ClusterRecordId =>
  ClusterRecordId.make(Base64Url.encode(sha256(new TextEncoder().encode(record))));

export const generateClusterPrivateKey = (): Uint8Array => p256.utils.randomPrivateKey();

/** A signer over a key held in memory, as a server keeps its member key. */
export interface SoftwareClusterSigner extends ClusterSigner {
  readonly signNow: (bytes: Uint8Array) => Uint8Array;
}

export const softwareClusterSigner = (privateKey: Uint8Array): SoftwareClusterSigner => {
  const publicKey = p256.getPublicKey(privateKey, false);
  const signNow = (bytes: Uint8Array) =>
    p256.sign(sha256(bytes), privateKey, { prehash: false, lowS: true }).toCompactRawBytes();
  return {
    publicJwk: {
      kty: "EC",
      crv: "P-256",
      x: Base64Url.encode(publicKey.slice(1, 33)),
      y: Base64Url.encode(publicKey.slice(33, 65)),
    },
    signNow,
    sign: (bytes) => Effect.sync(() => signNow(bytes)),
  };
};

const utf8 = (value: string) => new TextEncoder().encode(value);
const encodeSegment = (value: unknown) => Base64Url.encode(utf8(JSON.stringify(value)));

const signingInput = (jwk: ClusterPublicJwk, payload: unknown) =>
  `${encodeSegment({ alg: "ES256", typ: RECORD_TYP, jwk })}.${encodeSegment(payload)}`;

/** Signs any payload as a compact JWS that names the signer's key in its header. */
export const signClusterRecord = <E>(
  signer: ClusterSigner<E>,
  payload: unknown,
): Effect.Effect<ClusterSignedRecord, E> => {
  const input = signingInput(signer.publicJwk, payload);
  // Record ids include the signature. Normalize signatures from device keystores too.
  return signer.sign(utf8(input)).pipe(
    Effect.map((signature) => {
      const compact = p256.Signature.fromCompact(signature).normalizeS().toCompactRawBytes();
      return `${input}.${Base64Url.encode(compact)}`;
    }),
  );
};

export const signClusterRecordNow = (
  signer: SoftwareClusterSigner,
  payload: unknown,
): ClusterSignedRecord => {
  const input = signingInput(signer.publicJwk, payload);
  return `${input}.${Base64Url.encode(signer.signNow(utf8(input)))}`;
};

const RecordHeader = Schema.fromJsonString(
  Schema.Struct({
    alg: Schema.Literal("ES256"),
    typ: Schema.Literal(RECORD_TYP),
    jwk: ClusterPublicJwk,
  }),
);
const decodeHeader = Schema.decodeUnknownOption(RecordHeader);

const canonicalBytes = (value: string) => {
  const bytes = Result.getOrThrow(Base64Url.decode(value));
  if (Base64Url.encode(bytes) !== value) throw new Error("Non-canonical base64url.");
  return bytes;
};

export interface VerifiedClusterSignature {
  readonly id: ClusterRecordId;
  readonly record: ClusterSignedRecord;
  readonly signer: ClusterMemberKey;
  readonly jwk: ClusterPublicJwk;
  /** The payload as signed, not yet checked against any schema. */
  readonly json: string;
}

const readSignature = (
  record: string,
  checkSignature: boolean,
): Option.Option<VerifiedClusterSignature> => {
  const parts = record.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return Option.none();
  try {
    const header = decodeHeader(Result.getOrThrow(Base64Url.decodeString(parts[0])));
    if (Option.isNone(header)) return Option.none();
    const { jwk } = header.value;
    const x = canonicalBytes(jwk.x);
    const y = canonicalBytes(jwk.y);
    if (x.length !== 32 || y.length !== 32) return Option.none();
    const publicKey = new Uint8Array(65);
    publicKey[0] = 0x04;
    publicKey.set(x, 1);
    publicKey.set(y, 33);
    const verified =
      !checkSignature ||
      p256.verify(canonicalBytes(parts[2]), sha256(utf8(`${parts[0]}.${parts[1]}`)), publicKey, {
        prehash: false,
        format: "compact",
        lowS: true,
      });
    if (!verified) return Option.none();
    return Option.some({
      id: clusterRecordIdOf(record),
      record,
      signer: clusterMemberKeyOf(jwk),
      jwk,
      json: Result.getOrThrow(Base64Url.decodeString(parts[1])),
    });
  } catch {
    return Option.none();
  }
};

/** The signer and payload of a record whose signature holds. Says nothing about who the signer is. */
export const verifyClusterSignature = (record: string): Option.Option<VerifiedClusterSignature> =>
  readSignature(record, true);

const decodeSigned =
  <S extends Schema.Top>(schema: S, checkSignature = true) =>
  (record: string) =>
    readSignature(record, checkSignature).pipe(
      Option.flatMap((verified) =>
        Schema.decodeUnknownOption(Schema.fromJsonString(schema) as never)(verified.json).pipe(
          Option.map((payload) => ({ ...verified, payload: payload as S["Type"] })),
        ),
      ),
    );

export type VerifiedClusterRecord = VerifiedClusterSignature & {
  readonly payload: ClusterRecordPayload;
};

export const readClusterRecord: (record: string) => Option.Option<VerifiedClusterRecord> =
  decodeSigned(ClusterRecordPayload);

/**
 * A record read back from this member's own store, which checked its signature before keeping
 * it. The signature is not checked again: on a phone each check blocks the app for a moment.
 */
export const readStoredClusterRecord: (record: string) => Option.Option<VerifiedClusterRecord> =
  decodeSigned(ClusterRecordPayload, false);
export type VerifiedClusterRequest = VerifiedClusterSignature & {
  readonly payload: ClusterRequestPayload;
};
const readRequest: (record: string) => Option.Option<VerifiedClusterRequest> =
  decodeSigned(ClusterRequestPayload);
const readGrant = decodeSigned(ClusterExchangeGrant);

/**
 * A request this environment may act on: signed, addressed to it, and recent. The caller still
 * has to refuse a `jti` it has seen, and to work out whether the signer is a member.
 */
export const readClusterRequest = (
  record: string,
  expected: { readonly audience: EnvironmentId; readonly nowEpochSeconds: number },
) =>
  readRequest(record).pipe(
    Option.filter(
      ({ payload }) =>
        payload.aud === expected.audience &&
        Math.abs(expected.nowEpochSeconds - payload.iat) <= CLUSTER_REQUEST_MAX_SKEW_SECONDS,
    ),
  );

/** An exchange's answer, when the member expected signed it for the request sent. */
export const readClusterExchangeGrant = (
  record: string,
  expected: {
    readonly signer: ClusterMemberKey;
    readonly cluster: ClusterId;
    readonly environmentId: EnvironmentId;
    readonly jti: string;
  },
) =>
  readGrant(record).pipe(
    Option.filter(
      ({ signer, payload }) =>
        signer === expected.signer &&
        payload.cluster === expected.cluster &&
        payload.environmentId === expected.environmentId &&
        payload.re === expected.jti,
    ),
    Option.map(({ payload }) => payload.grant),
  );

type Signed<P> = VerifiedClusterSignature & { readonly payload: P };

export interface ClusterAdmissionState {
  readonly record: Signed<ClusterAdmission>;
  /** Steps from the creating key: 1 for an admission it signed itself. */
  readonly depth: number;
  /** Whether the membership stands. An ended one may still vouch for records it kept. */
  readonly active: boolean;
  /** The records an ended admission still vouches for. */
  readonly kept: ReadonlySet<ClusterRecordId>;
}

export interface ClusterMember {
  readonly key: ClusterMemberKey;
  readonly kind: ClusterMemberKind;
  readonly environmentId: EnvironmentId | undefined;
  readonly label: string;
  readonly serve: boolean;
  readonly reach: boolean;
  readonly admit: boolean;
  readonly access: ClusterAdmission["access"];
  /** The standing admissions of this key, the one closest to the creating key first. */
  readonly admissions: ReadonlyArray<ClusterRecordId>;
  /** Where a serving member says it answers. Hints: whoever connects checks who answers. */
  readonly urls: ReadonlyArray<string>;
  readonly routeSeq: number;
  readonly offer?: ClusterAdmission["access"] | undefined;
}

/** A standing share: the cluster whose members this cluster's servers let in. */
export interface ClusterShared {
  readonly id: ClusterRecordId;
  readonly to: ClusterId;
  readonly name: string;
  readonly invite: string;
}

export interface ClusterView {
  readonly cluster: ClusterId;
  readonly name: string | undefined;
  readonly members: ReadonlyArray<ClusterMember>;
  readonly shares: ReadonlyArray<ClusterShared>;
  /** Every admission that traces back to the creating key, standing or ended. */
  readonly admissions: ReadonlyMap<ClusterRecordId, ClusterAdmissionState>;
  /** The records that count. Anything else can be dropped. */
  readonly accepted: ReadonlySet<ClusterRecordId>;
}

const ACCESS_ORDER: ReadonlyArray<ClusterAdmission["access"]> = [
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

/** The narrower of two access levels. */
export const narrowerClusterAccess = (
  left: ClusterAdmission["access"],
  right: ClusterAdmission["access"],
) => (ACCESS_ORDER.indexOf(left) <= ACCESS_ORDER.indexOf(right) ? left : right);

const widerAccess = (left: ClusterAdmission["access"], right: ClusterAdmission["access"]) =>
  ACCESS_ORDER.indexOf(left) >= ACCESS_ORDER.indexOf(right) ? left : right;

const isAdmission = (record: VerifiedClusterRecord): record is Signed<ClusterAdmission> =>
  record.payload.t === "admit";
const isRevocation = (record: VerifiedClusterRecord): record is Signed<ClusterRevocation> =>
  record.payload.t === "revoke";
const isRoute = (record: VerifiedClusterRecord): record is Signed<ClusterRoute> =>
  record.payload.t === "route";
const isGenesis = (record: VerifiedClusterRecord): record is Signed<ClusterGenesis> =>
  record.payload.t === "genesis";
const isShare = (record: VerifiedClusterRecord): record is Signed<ClusterShare> =>
  record.payload.t === "share";

const byId = (left: { readonly id: string }, right: { readonly id: string }) =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * Works out who is in a cluster, the same on every member whatever order records arrived in.
 * Admissions settle from the creating key outwards: a member can end the admission of one no
 * closer to that key than itself, and two at the same distance that remove each other both go.
 */
export const evaluateCluster = (
  cluster: ClusterId,
  records: Iterable<VerifiedClusterRecord>,
): ClusterView => {
  const all = [...records]
    .filter((record) => record.payload.cluster === cluster)
    .sort(byId)
    .filter((record, index, sorted) => index === 0 || sorted[index - 1]!.id !== record.id);
  const admissions = new Map(all.filter(isAdmission).map((record) => [record.id, record]));
  const fromRoot = (record: VerifiedClusterRecord) => (record.signer as string) === cluster;

  const depths = new Map<ClusterRecordId, number | undefined>();
  const depthOf = (id: ClusterRecordId): number | undefined => {
    if (depths.has(id)) return depths.get(id);
    // Claimed before the walk so a cycle, which a hash cannot form anyway, reads as no depth.
    depths.set(id, undefined);
    const record = admissions.get(id);
    if (record === undefined) return undefined;
    const { via } = record.payload;
    const parent = via === undefined ? 0 : depthOf(via);
    const depth = parent === undefined ? undefined : parent + 1;
    depths.set(id, depth);
    return depth;
  };

  const wellFormed = ({ payload }: Signed<ClusterAdmission>) =>
    (payload.kind === "client" || payload.environmentId !== undefined) &&
    (!payload.admit || (payload.kind === "server" && payload.reach));

  const levels = new Map<number, Array<Signed<ClusterAdmission>>>();
  for (const record of admissions.values()) {
    const depth = depthOf(record.id);
    if (depth === undefined || !wellFormed(record)) continue;
    levels.set(depth, [...(levels.get(depth) ?? []), record]);
  }
  const revocationsOf = new Map<ClusterRecordId, Array<Signed<ClusterRevocation>>>();
  for (const record of all.filter(isRevocation)) {
    const { target } = record.payload;
    revocationsOf.set(target, [...(revocationsOf.get(target) ?? []), record]);
  }

  const settled = new Map<ClusterRecordId, ClusterAdmissionState>();
  const vouches = (state: ClusterAdmissionState, id: ClusterRecordId) =>
    state.active || state.kept.has(id);
  /** Whether a record signed through a settled admission counts. */
  const authorized = (record: VerifiedClusterRecord, via: ClusterRecordId | undefined) => {
    if (via === undefined) return fromRoot(record);
    const state = settled.get(via);
    return (
      state !== undefined &&
      state.record.payload.admit &&
      state.record.payload.subject === record.signer &&
      vouches(state, record.id)
    );
  };
  const keptBy = (revocations: ReadonlyArray<Signed<ClusterRevocation>>) => {
    let kept: Set<ClusterRecordId> | undefined;
    for (const { payload } of revocations) {
      const next = new Set(payload.keep);
      kept = kept === undefined ? next : new Set([...kept].filter((id) => next.has(id)));
    }
    return kept ?? new Set<ClusterRecordId>();
  };

  const accepted = new Set<ClusterRecordId>();
  for (const depth of [...levels.keys()].sort((left, right) => left - right)) {
    const candidates = levels
      .get(depth)!
      .filter((record) => authorized(record, record.payload.via));
    const candidateIds = new Set(candidates.map((record) => record.id));
    // Removals by the creating key, by the member itself, and by members closer to that key.
    const senior = new Map(
      candidates.map((record) => [
        record.id,
        (revocationsOf.get(record.id) ?? []).filter((revocation) => {
          const { via } = revocation.payload;
          if (via === record.id) return revocation.signer === record.payload.subject;
          return via === undefined || !candidateIds.has(via) ? authorized(revocation, via) : false;
        }),
      ]),
    );
    // Removals between members at this distance, judged on the senior removals alone so that
    // neither of two that remove each other can undo the other's by going first.
    const peer = new Map(
      candidates.map((record) => [
        record.id,
        (revocationsOf.get(record.id) ?? []).filter((revocation) => {
          const { via } = revocation.payload;
          if (via === undefined || via === record.id || !candidateIds.has(via)) return false;
          const signer = admissions.get(via)!;
          const ended = senior.get(via)!;
          return (
            signer.payload.admit &&
            signer.payload.subject === revocation.signer &&
            (ended.length === 0 || keptBy(ended).has(revocation.id))
          );
        }),
      ]),
    );
    for (const record of candidates) {
      const effective = [...senior.get(record.id)!, ...peer.get(record.id)!];
      settled.set(record.id, {
        record,
        depth,
        active: effective.length === 0,
        kept: keptBy(effective),
      });
      accepted.add(record.id);
      for (const revocation of effective) accepted.add(revocation.id);
    }
  }

  const members = new Map<ClusterMemberKey, ClusterMember>();
  const standing = [...settled.values()]
    .filter((state) => state.active)
    .sort((left, right) => left.depth - right.depth || byId(left.record, right.record));
  for (const { record } of standing) {
    const { payload } = record;
    const serve = payload.kind === "server" && payload.serve;
    const known = members.get(payload.subject);
    if (known === undefined) {
      members.set(payload.subject, {
        key: payload.subject,
        kind: payload.kind,
        environmentId: payload.kind === "server" ? payload.environmentId : undefined,
        label: payload.label,
        serve,
        reach: payload.reach,
        admit: payload.admit,
        access: payload.access,
        admissions: [record.id],
        urls: [],
        routeSeq: -1,
      });
      continue;
    }
    // A key admitted twice is one member. An admission that says it is something else is not.
    if (
      known.kind !== payload.kind ||
      known.environmentId !== (payload.kind === "server" ? payload.environmentId : undefined)
    ) {
      continue;
    }
    members.set(payload.subject, {
      ...known,
      serve: known.serve || serve,
      reach: known.reach || payload.reach,
      admit: known.admit || payload.admit,
      access: widerAccess(known.access, payload.access),
      admissions: [...known.admissions, record.id],
    });
  }

  for (const route of all.filter(isRoute)) {
    const state = settled.get(route.payload.via);
    const member = members.get(route.signer);
    if (
      state === undefined ||
      !state.active ||
      state.record.payload.subject !== route.signer ||
      member === undefined ||
      !member.serve ||
      route.payload.seq <= member.routeSeq
    ) {
      continue;
    }
    accepted.add(route.id);
    members.set(route.signer, {
      ...member,
      urls: route.payload.urls,
      label: route.payload.label,
      routeSeq: route.payload.seq,
      offer: route.payload.offer,
    });
  }

  // Any member that may admit can share the cluster or end a share: ending one only narrows.
  const shares: Array<ClusterShared> = [];
  for (const share of all.filter(isShare)) {
    if (!authorized(share, share.payload.via)) continue;
    accepted.add(share.id);
    const ended = (revocationsOf.get(share.id) ?? []).filter((revocation) =>
      authorized(revocation, revocation.payload.via),
    );
    for (const revocation of ended) accepted.add(revocation.id);
    if (ended.length > 0 || share.payload.to === cluster) continue;
    const { to, name, invite } = share.payload;
    shares.push({ id: share.id, to, name, invite });
  }

  const named = all
    .filter(isGenesis)
    .filter(fromRoot)
    .sort((left, right) => left.payload.at - right.payload.at || byId(left, right));
  for (const genesis of named) accepted.add(genesis.id);

  return {
    cluster,
    name: named.at(-1)?.payload.name,
    members: [...members.values()].sort((left, right) =>
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
    ),
    shares,
    admissions: settled,
    accepted,
  };
};

/** An admission and the admissions it rests on, the one the creating key signed first. */
export const clusterChainOf = (
  view: ClusterView,
  admission: ClusterRecordId,
): ReadonlyArray<ClusterSignedRecord> => {
  const chain: Array<ClusterSignedRecord> = [];
  let next: ClusterRecordId | undefined = admission;
  while (next !== undefined) {
    const state = view.admissions.get(next);
    if (state === undefined) break;
    chain.unshift(state.record.record);
    next = state.record.payload.via;
  }
  return chain;
};

/** The admissions, removals and shares signed through an admission, as a removal that keeps them lists. */
export const clusterRecordsSignedVia = (
  records: Iterable<VerifiedClusterRecord>,
  admission: ClusterRecordId,
): ReadonlyArray<ClusterRecordId> =>
  [...records]
    .filter(
      (record) =>
        (record.payload.t === "admit" ||
          record.payload.t === "revoke" ||
          record.payload.t === "share") &&
        record.payload.via === admission &&
        // A member's own leaving is signed through the admission it ends.
        !(record.payload.t === "revoke" && record.payload.target === admission),
    )
    .map((record) => record.id);

const InviteJson = Schema.fromJsonString(ClusterInvite);
const decodeInviteJson = Schema.decodeUnknownOption(InviteJson);
const encodeInviteJson = Schema.encodeSync(InviteJson);

export const encodeClusterInvite = (invite: ClusterInvite): string =>
  `${CLUSTER_INVITE_PREFIX}${Base64Url.encode(utf8(encodeInviteJson(invite)))}`;

export const decodeClusterInvite = (text: string): Option.Option<ClusterInvite> => {
  const trimmed = text.trim();
  if (!trimmed.startsWith(CLUSTER_INVITE_PREFIX)) return Option.none();
  return Base64Url.decodeString(trimmed.slice(CLUSTER_INVITE_PREFIX.length)).pipe(
    Result.getOrUndefined,
    Option.fromUndefinedOr,
    Option.flatMap(decodeInviteJson),
  );
};

/** The cluster id a public key creates. */
export const clusterIdOf = (jwk: ClusterPublicJwk): ClusterId =>
  ClusterId.make(computeDpopJwkThumbprint(jwk));

/** Room for a status report in a sync request, well under a signed record's limit. */
const CLUSTER_STATUS_MAX_JSON_LENGTH = 9_000;

/** Keeps a status report within what a sync request carries, dropping its last reaches first. */
export const fitClusterStatusReport = (report: ClusterStatusReport): ClusterStatusReport => {
  let reaches = report.reaches.slice(0, CLUSTER_STATUS_MAX_REACHES);
  while (
    reaches.length > 0 &&
    JSON.stringify({ ...report, reaches }).length > CLUSTER_STATUS_MAX_JSON_LENGTH
  ) {
    reaches = reaches.slice(0, -1);
  }
  return { ...report, reaches };
};
