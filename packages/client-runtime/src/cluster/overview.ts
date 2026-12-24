import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ClusterId,
  ClusterInfo,
  ClusterMemberKey,
  ClusterMemberKind,
  ClusterMemberReport,
  ClusterReach,
} from "@t3tools/contracts/cluster";

import type { ClusterSummary } from "./deviceClusters.ts";

/** A connected environment and the trust clusters it says it is in. */
export interface ClusterSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly clusters: ReadonlyArray<ClusterInfo>;
}

/** A connected environment that is in a cluster, and through which it is managed. */
export interface ClusterHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly info: ClusterInfo;
}

export interface ClusterOverviewMember {
  readonly key: ClusterMemberKey;
  readonly kind: ClusterMemberKind;
  readonly label: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly serve: boolean;
  readonly reach: boolean;
  readonly admit: boolean;
  /** Unknown when only this device's records name the member. */
  readonly access: AuthMcpClientAccess | undefined;
  /** This app, as the cluster's device member. */
  readonly isDevice: boolean;
  /** Set when this member is a connected environment. */
  readonly host: ClusterHost | undefined;
}

/** One cluster as this device and every connected environment in it know it, together. */
export interface ClusterOverview {
  readonly cluster: ClusterId;
  readonly name: string;
  readonly members: ReadonlyArray<ClusterOverviewMember>;
  /** This device's own membership, standing or ended. */
  readonly device: ClusterSummary | undefined;
  /** Connected environments in the cluster, including ones removed from it. */
  readonly hosts: ReadonlyArray<ClusterHost>;
  /** Each member's newest report. This device's is always its current one. */
  readonly reports: ReadonlyMap<ClusterMemberKey, ClusterMemberReport>;
}

const byLabel = (left: { readonly label: string }, right: { readonly label: string }) =>
  left.label.localeCompare(right.label);

/** Machines first, then devices, each by name. */
const memberOrder = (left: ClusterOverviewMember, right: ClusterOverviewMember) =>
  Number(right.kind === "server") - Number(left.kind === "server") || byLabel(left, right);

const newer = (left: ClusterMemberReport, right: ClusterMemberReport) =>
  right.at > left.at || (right.at === left.at && right.heardAt > left.heardAt);

/** Unites this device's memberships with what every connected environment says, by cluster. */
export function clusterOverviews(
  device: ReadonlyArray<ClusterSummary>,
  sources: ReadonlyArray<ClusterSource>,
): ReadonlyArray<ClusterOverview> {
  const ids = new Set<ClusterId>([
    ...device.map((each) => each.cluster),
    ...sources.flatMap((source) => source.clusters.map((info) => info.cluster)),
  ]);
  const overviews = [...ids].map((cluster): ClusterOverview => {
    const mine = device.find((each) => each.cluster === cluster);
    const hosts = sources.flatMap((source) =>
      source.clusters
        .filter((info) => info.cluster === cluster)
        .map((info) => ({ environmentId: source.environmentId, label: source.label, info })),
    );
    const standing = hosts.filter((host) => host.info.standing === "member");
    const hostOf = (environmentId: EnvironmentId | undefined) =>
      environmentId === undefined
        ? undefined
        : standing.find((host) => host.environmentId === environmentId);

    const members = new Map<ClusterMemberKey, ClusterOverviewMember>();
    for (const host of standing) {
      for (const member of host.info.members) {
        if (members.has(member.key)) continue;
        members.set(member.key, {
          key: member.key,
          kind: member.kind,
          label: member.label,
          environmentId: member.environmentId,
          serve: member.serve,
          reach: member.reach,
          admit: member.admit,
          access: member.access,
          isDevice: false,
          host: hostOf(member.environmentId),
        });
      }
    }
    const deviceKey =
      mine?.standing === "member" ? mine.members.find((member) => member.self)?.key : undefined;
    if (mine?.standing === "member") {
      for (const member of mine.members) {
        const known = members.get(member.key);
        if (known !== undefined) {
          if (member.self) members.set(member.key, { ...known, isDevice: true });
          continue;
        }
        members.set(member.key, {
          key: member.key,
          kind: member.kind,
          label: member.label,
          environmentId: member.environmentId,
          serve: member.serve,
          reach: member.reach,
          admit: member.admit,
          access: undefined,
          isDevice: member.self,
          host: hostOf(member.environmentId),
        });
      }
    }

    const reports = new Map<ClusterMemberKey, ClusterMemberReport>();
    for (const host of standing) {
      for (const report of host.info.reports ?? []) {
        if (!members.has(report.member)) continue;
        const held = reports.get(report.member);
        if (held === undefined || newer(held, report)) reports.set(report.member, report);
      }
    }
    if (mine !== undefined && deviceKey !== undefined) {
      reports.set(deviceKey, { member: deviceKey, heardAt: mine.report.at, ...mine.report });
    }

    return {
      cluster,
      name: standing[0]?.info.name ?? mine?.name ?? hosts[0]?.info.name ?? cluster,
      members: [...members.values()].sort(memberOrder),
      device: mine,
      hosts,
      reports,
    };
  });
  return overviews.sort(byName);
}

const byName = (left: ClusterOverview, right: ClusterOverview) =>
  left.name.localeCompare(right.name) || (left.cluster < right.cluster ? -1 : 1);

export type ClusterReachKind = ClusterReach["via"] | "waiting" | "unknown";

export type ClusterReachCell =
  | { readonly kind: "self" }
  | {
      readonly kind: ClusterReachKind;
      /** What the row's member said about this column's, when it said anything. */
      readonly reach: ClusterReach | undefined;
      readonly report: ClusterMemberReport | undefined;
    };

export interface ClusterReachGrid {
  /** Members that reach others. */
  readonly rows: ReadonlyArray<ClusterOverviewMember>;
  /** Members that serve. */
  readonly columns: ReadonlyArray<
    ClusterOverviewMember & { readonly environmentId: EnvironmentId }
  >;
  readonly cells: ReadonlyArray<ReadonlyArray<ClusterReachCell>>;
}

/**
 * Who reaches whom, from the members' own reports. Every member that reaches should hold a
 * connection to every member that serves, so one it does not report, or that last failed, is
 * waiting; a member that sent no report at all is unknown.
 */
export function clusterReachGrid(overview: ClusterOverview): ClusterReachGrid {
  const rows = overview.members.filter((member) => member.reach);
  const columns = overview.members.flatMap((member) =>
    member.serve && member.environmentId !== undefined
      ? [{ ...member, environmentId: member.environmentId }]
      : [],
  );
  const cells = rows.map((row) => {
    const report = overview.reports.get(row.key);
    return columns.map((column): ClusterReachCell => {
      if (row.key === column.key) return { kind: "self" };
      if (report === undefined) return { kind: "unknown", reach: undefined, report };
      const reach = report.reaches.find((each) => each.environmentId === column.environmentId);
      if (reach === undefined || reach.failing === true) return { kind: "waiting", reach, report };
      return { kind: reach.via, reach, report };
    });
  });
  return { rows, columns, cells };
}

/** An environment members reach that is not in the cluster. */
export interface ClusterOutsider {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly seenBy: ReadonlyArray<{
    readonly member: ClusterOverviewMember;
    readonly reach: ClusterReach;
  }>;
}

export function clusterOutsiders(overview: ClusterOverview): ReadonlyArray<ClusterOutsider> {
  const inside = new Set(overview.members.flatMap((member) => member.environmentId ?? []));
  const found = new Map<
    EnvironmentId,
    { label: string | undefined; seenBy: Array<ClusterOutsider["seenBy"][number]> }
  >();
  for (const member of overview.members) {
    for (const reach of overview.reports.get(member.key)?.reaches ?? []) {
      if (inside.has(reach.environmentId)) continue;
      const entry = found.get(reach.environmentId) ?? { label: undefined, seenBy: [] };
      entry.label ??= reach.label;
      entry.seenBy.push({ member, reach });
      found.set(reach.environmentId, entry);
    }
  }
  return [...found]
    .map(([environmentId, entry]) => ({
      environmentId,
      label: entry.label ?? environmentId,
      seenBy: entry.seenBy,
    }))
    .sort(byLabel);
}
