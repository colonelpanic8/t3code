import {
  ClusterManageError,
  type ClusterConfigureInput,
  type ClusterCreateInput,
  type ClusterEnvironmentJoinInput,
  type ClusterId,
  type ClusterInfo,
  type ClusterInviteCreateInput,
  type ClusterMemberReport,
  type ClusterRemoveMemberInput,
  type ClusterShareInput,
  type ClusterUnshareInput,
} from "@t3tools/contracts/cluster";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as ClusterAccess from "./ClusterAccess.ts";
import * as Clusters from "./Clusters.ts";

const SHARE_INVITE_TTL = Duration.days(365);
/** Members that are off answer nothing; the keeper finishes what this leaves undone. */
const SETTLE_WITHIN = Duration.seconds(15);

const toManageError = (error: Clusters.ClusterError) =>
  new ClusterManageError({ reason: error.reason, message: error.message });

const toInfo = (
  summary: Clusters.ClusterSummary,
  reports?: ReadonlyArray<ClusterMemberReport>,
): ClusterInfo => ({
  cluster: summary.cluster,
  name: summary.name,
  standing: summary.self === undefined ? "ended" : "member",
  canAdmit: summary.self?.admit === true,
  holdsCreatingKey: summary.holdsCreatingKey,
  offer: summary.offer,
  ...(summary.advertise === undefined ? {} : { urls: summary.advertise }),
  managed: summary.managed,
  ...(summary.sharedFrom === undefined ? {} : { sharedFrom: summary.sharedFrom }),
  sharedWith: summary.sharedWith,
  members: summary.members.map((member) => ({
    key: member.key,
    kind: member.kind,
    ...(member.environmentId === undefined ? {} : { environmentId: member.environmentId }),
    label: member.label,
    serve: member.serve,
    reach: member.reach,
    admit: member.admit,
    access: member.access,
    urls: member.urls,
    self: member.key === summary.self?.key,
  })),
  joinedAt: summary.joinedAt,
  ...(summary.lastSyncedAt === undefined ? {} : { lastSyncedAt: summary.lastSyncedAt }),
  ...(reports === undefined ? {} : { reports }),
});

/** What a client connected to this environment may do with its trust clusters. */
export const makeHandlers = (
  clusters: Clusters.Clusters["Service"],
  access: ClusterAccess.ClusterAccess["Service"],
) => {
  // Reports only inform, so one that cannot be read leaves the cluster listed without them.
  const withReports = (summary: Clusters.ClusterSummary) =>
    clusters.reports(summary.cluster).pipe(
      Effect.option,
      Effect.map((reports) => toInfo(summary, reports._tag === "Some" ? reports.value : undefined)),
    );
  const list = clusters.list.pipe(
    Effect.flatMap(Effect.forEach(withReports)),
    Effect.map((all) => ({ clusters: all })),
  );

  // What a change calls for is done now, so the client that made it sees the result.
  const settle = access.enforce.pipe(
    Effect.andThen(clusters.reconcile),
    Effect.andThen(access.enforce),
    Effect.timeoutOption(SETTLE_WITHIN),
    Effect.catchTags({
      ClusterError: (error) =>
        Effect.logWarning("Could not bring the clusters in line after a change", error),
    }),
  );
  const owned = Effect.fn("ClusterRpc.owned")(function* (cluster: ClusterId) {
    const summary = yield* clusters.get(cluster);
    if (summary.managed) {
      return yield* new Clusters.ClusterError({
        reason: "not_allowed",
        message: `${summary.name} is set in this environment's clusters file. Change it there.`,
      });
    }
    return summary;
  });

  const invite = Effect.fn("ClusterRpc.invite")(function* (input: ClusterInviteCreateInput) {
    const forCluster = input.for === "cluster";
    const server = input.for === "server";
    return yield* clusters.invite({
      cluster: input.cluster,
      kind: input.for === "client" ? "client" : "server",
      serve: forCluster || (server && input.role !== "reachOnly"),
      reach: input.for === "client" || (server && input.role !== "provideOnly"),
      admit: server && input.admit === true,
      access: input.access ?? "full-access",
      uses: forCluster || input.reusable === true ? null : 1,
      ttl:
        input.ttlSeconds === undefined
          ? forCluster
            ? SHARE_INVITE_TTL
            : undefined
          : Duration.seconds(input.ttlSeconds),
    });
  });

  return {
    [WS_METHODS.clustersList]: () => list.pipe(Effect.mapError(toManageError)),
    [WS_METHODS.clustersInvites]: ({ cluster }: { readonly cluster: ClusterId }) =>
      clusters.invites(cluster).pipe(
        Effect.map((invites) => ({
          invites: invites.map(({ kind, usesLeft, ...rest }) => ({
            ...rest,
            ...(kind === undefined ? {} : { kind }),
            ...(usesLeft === undefined ? {} : { usesLeft }),
          })),
        })),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersCreate]: (input: ClusterCreateInput) =>
      clusters.create(input).pipe(
        Effect.tap(() => settle),
        Effect.andThen((created) => clusters.get(created.cluster)),
        Effect.flatMap(withReports),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersJoin]: (input: ClusterEnvironmentJoinInput) =>
      clusters
        .join({
          invite: input.invite,
          provideOnly: input.role === "provideOnly",
          reachOnly: input.role === "reachOnly",
          offer: input.offer,
        })
        .pipe(
          Effect.tap(() => settle),
          Effect.andThen((joined) => clusters.get(joined.cluster)),
          Effect.flatMap(withReports),
          Effect.mapError(toManageError),
        ),
    [WS_METHODS.clustersLeave]: ({ cluster }: { readonly cluster: ClusterId }) =>
      owned(cluster).pipe(
        Effect.andThen(clusters.leave(cluster)),
        Effect.andThen(settle),
        Effect.asVoid,
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersRemoveMember]: (input: ClusterRemoveMemberInput) =>
      clusters
        .remove(input)
        .pipe(Effect.andThen(settle), Effect.asVoid, Effect.mapError(toManageError)),
    [WS_METHODS.clustersInvite]: (input: ClusterInviteCreateInput) =>
      invite(input).pipe(Effect.mapError(toManageError)),
    [WS_METHODS.clustersRevokeInvite]: ({ inviteId }: { readonly inviteId: string }) =>
      clusters.revokeInvite(inviteId).pipe(
        Effect.map((revoked) => ({ revoked })),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersShare]: (input: ClusterShareInput) =>
      clusters.share(input).pipe(
        Effect.tap(() => settle),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersUnshare]: (input: ClusterUnshareInput) =>
      clusters.unshare(input).pipe(
        Effect.tap((ended) => (ended ? settle : Effect.void)),
        Effect.map((ended) => ({ ended })),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersConfigure]: (input: ClusterConfigureInput) =>
      owned(input.cluster).pipe(
        Effect.andThen(
          clusters.configure({
            cluster: input.cluster,
            offer: input.offer,
            advertise: input.urls,
          }),
        ),
        Effect.andThen(settle),
        Effect.andThen(clusters.get(input.cluster)),
        Effect.flatMap(withReports),
        Effect.mapError(toManageError),
      ),
    [WS_METHODS.clustersSync]: () =>
      clusters.reconcile.pipe(
        Effect.andThen(access.enforce),
        Effect.andThen(list),
        Effect.mapError(toManageError),
      ),
  };
};
