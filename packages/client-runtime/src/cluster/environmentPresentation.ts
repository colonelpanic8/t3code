import type {
  ClusterInfo,
  ClusterInviteCreateInput,
  ClusterInviteInfo,
  ClusterMemberInfo,
  ClusterServerRole,
} from "@t3tools/contracts";
import { decodeClusterInvite } from "@t3tools/shared/cluster";
import { mSource, msg } from "gt-i18n";
import * as Option from "effect/Option";
import type { M } from "gt-i18n";

import type { Marked } from "../errors/translatable.ts";

/** A member's kind and what it may do, as plain words in the order shown. */
export function clusterMemberWords(
  member: Pick<ClusterMemberInfo, "kind" | "serve" | "reach" | "admit">,
  resolve: M = mSource,
): ReadonlyArray<string> {
  return [
    member.kind === "server"
      ? resolve(msg({ context: "a cluster member that hosts an environment" })`Machine`)
      : resolve(msg({ context: "a cluster member that runs the app" })`Device`),
    ...(member.serve ? [resolve(msg("Lets members in"))] : []),
    ...(member.reach ? [resolve(msg("Is let in"))] : []),
    ...(member.admit ? [resolve(msg("May invite and remove members"))] : []),
  ];
}

/** Whether a cluster has another machine for this environment to exchange news with. */
export const clusterHasOtherMachines = (cluster: Pick<ClusterInfo, "members">): boolean =>
  cluster.members.some((member) => member.kind === "server" && !member.self);

/** How a machine stands in a cluster, for the invite and join forms. */
export const CLUSTER_SERVER_ROLE_CHOICES: ReadonlyArray<{
  readonly role: ClusterServerRole;
  readonly label: Marked;
  readonly description: Marked;
}> = [
  {
    role: "both",
    label: msg({ context: "a machine both lets cluster members in and is let in" })`Both ways`,
    description: msg("Lets the cluster's members in and gets access to them."),
  },
  {
    role: "provideOnly",
    label: msg("Lets others in only"),
    description: msg("Lets the cluster's members in and gets access to none of them."),
  },
  {
    role: "reachOnly",
    label: msg("Is let in only"),
    description: msg("Gets access to the cluster's members and lets none of them in."),
  },
];

export type ClusterInviteTarget = ClusterInviteCreateInput["for"];

/** Who an invitation can be for. */
export const CLUSTER_INVITE_TARGET_CHOICES: ReadonlyArray<{
  readonly target: ClusterInviteTarget;
  readonly label: Marked;
  readonly description: Marked;
}> = [
  {
    target: "server",
    label: msg("A machine"),
    description: msg("A computer that hosts an environment, such as a server or a desktop."),
  },
  {
    target: "client",
    label: msg("A device"),
    description: msg("A phone or browser that runs the app."),
  },
  {
    target: "cluster",
    label: msg("Another cluster"),
    description: msg(
      "Its machines let this cluster's members in and get no access to this cluster's machines.",
    ),
  },
];

const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/** How long an invitation can be used. */
export const CLUSTER_INVITE_TTL_CHOICES: ReadonlyArray<{
  readonly seconds: number;
  readonly label: Marked;
}> = [
  { seconds: HOUR_SECONDS, label: msg("1 hour") },
  { seconds: DAY_SECONDS, label: msg("1 day") },
  { seconds: 7 * DAY_SECONDS, label: msg("7 days") },
  { seconds: 30 * DAY_SECONDS, label: msg("30 days") },
  { seconds: 365 * DAY_SECONDS, label: msg("1 year") },
];

/** One hour for a member, as `t3 cluster invite` gives; a year for a cluster's standing share. */
export const defaultClusterInviteTtlSeconds = (target: ClusterInviteTarget): number =>
  target === "cluster" ? 365 * DAY_SECONDS : HOUR_SECONDS;

/** The request an invite form's choices make; options a target ignores are left out. */
export function clusterInviteRequest(form: {
  readonly cluster: ClusterInviteCreateInput["cluster"];
  readonly target: ClusterInviteTarget;
  readonly role: ClusterServerRole;
  readonly admit: boolean;
  readonly reusable: boolean;
  readonly ttlSeconds: number;
}): ClusterInviteCreateInput {
  return {
    cluster: form.cluster,
    for: form.target,
    ...(form.target === "server"
      ? { role: form.role, admit: form.role !== "provideOnly" && form.admit }
      : {}),
    ...(form.target === "cluster" ? {} : { reusable: form.reusable }),
    ttlSeconds: form.ttlSeconds,
  };
}

/** What to do with a new invitation, by who it is for. */
export function clusterInviteInstructions(target: ClusterInviteTarget, resolve: M = mSource) {
  switch (target) {
    case "server":
      return resolve(
        msg`On the other machine, run ${{ command: "t3 cluster join <invitation>" }}, or paste it under Join a cluster in that environment's cluster settings.`,
      );
    case "client":
      return resolve(
        msg(
          "On the device, open Settings → Environments → Clusters → Join a cluster and paste it.",
        ),
      );
    case "cluster":
      return resolve(
        msg`In the other cluster, on a machine that may invite members, run ${{ command: "t3 cluster share <its cluster> <invitation>" }} or use Share with another cluster there.`,
      );
  }
}

/** How long an open invitation lasts and how often it can still be used. */
export function clusterInviteUseText(
  invite: Pick<ClusterInviteInfo, "usesLeft">,
  expires: string,
  resolve: M = mSource,
): string {
  return invite.usesLeft === undefined
    ? resolve(msg`Reusable. Expires ${{ time: expires }}.`)
    : resolve(msg`Uses left: ${{ count: String(invite.usesLeft) }}. Expires ${{ time: expires }}.`);
}

/** The addresses typed into an override field, one per line or separated by commas. */
export const parseClusterAddresses = (text: string): ReadonlyArray<string> =>
  text
    .split(/[\n,]/)
    .map((address) => address.trim())
    .filter((address) => address.length > 0);

/** Past this a QR code is too dense to scan from a screen, and soon too long to encode. */
const CLUSTER_INVITE_QR_MAX_LENGTH = 1_500;

/** Whether an invitation is worth showing as a QR code: a device scans it, and it must fit. */
export const clusterInviteShowsQr = (target: ClusterInviteTarget, token: string): boolean =>
  target === "client" && token.length <= CLUSTER_INVITE_QR_MAX_LENGTH;

/** The invitation a scanned QR code holds, or undefined when it holds something else. */
export const clusterInviteFromQr = (data: string): string | undefined => {
  const invite = data.trim();
  return Option.isSome(decodeClusterInvite(invite)) ? invite : undefined;
};
