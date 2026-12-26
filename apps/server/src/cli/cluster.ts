import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { ClusterMember } from "@t3tools/shared/cluster";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as Clusters from "../cluster/Clusters.ts";
import { expandHomePath } from "../os-jank.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { renderTerminalQrCode } from "../startupAccess.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  DurationFromString,
  resolveCliAuthConfig,
} from "./config.ts";
import { layerPeerLinks } from "./environment.ts";

/**
 * Clusters live in this environment's database and secret store, so these commands work
 * whether or not its server is running. A running server acts on what they store within
 * moments: it announces its address, links the members, and ends access that was withdrawn.
 */
const runWithClusters = Effect.fn("cluster.runWithClusters")(function* <A, E>(
  flags: CliAuthLocationFlags,
  run: (
    clusters: Clusters.Clusters["Service"],
    here: { readonly serverRunning: boolean },
  ) => Effect.Effect<A, E>,
  options?: { readonly quietLogs?: boolean },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  const runtime = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.orElseSucceed(() => Option.none()),
  );
  const serverRunning = Option.isSome(runtime);
  // Fleet services set the environment id in their own process, outside the CLI's shell.
  const local =
    Option.isSome(runtime) && runtime.value.environmentIdOverride
      ? { ...config, environmentIdOverride: runtime.value.environmentIdOverride }
      : config;
  return yield* Clusters.Clusters.pipe(
    Effect.flatMap((clusters) => run(clusters, { serverRunning })),
    // A refusal or an unreachable member is an expected outcome: print its message, not a stack.
    Effect.catchIf(Schema.is(Clusters.ClusterError), (error) =>
      Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
    ),
    Effect.provide(Clusters.layer.pipe(Layer.provide(layerPeerLinks(local, options)))),
  );
});

const SHARE_INVITE_TTL = Duration.days(365);
const ROUTE_WAIT_STEP = Duration.seconds(3);
const ROUTE_WAIT_TRIES = 15;

export class ClusterUsageError extends Schema.TaggedError<ClusterUsageError>()(
  "ClusterUsageError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const clusterArgument = Argument.String("cluster").pipe(
  Argument.withDescription("The cluster's name, or the start of its id, from `t3 cluster list`."),
);

const urlFlag = Flag.String("url").pipe(
  Flag.withDescription(
    "An address other members reach this environment at, in place of the ones its server finds. Repeatable.",
  ),
  Flag.atLeast(0),
);

const offerFlag = Flag.Literals("offer", AuthMcpClientAccess.literals).pipe(
  Flag.withDescription(
    "The most another member's agents may do here: read-only, or the broadest runtime mode.",
  ),
  Flag.optional,
);

/** Finds one cluster by name or by the start of its id. */
const findCluster = Effect.fn("cluster.findCluster")(function* (
  clusters: Clusters.Clusters["Service"],
  wanted: string,
) {
  const all = yield* clusters.list;
  const named = all.filter((each) => each.name === wanted);
  const matches = named.length > 0 ? named : all.filter((each) => each.cluster.startsWith(wanted));
  const [found] = matches;
  if (found === undefined || matches.length > 1) {
    return yield* new ClusterUsageError({
      detail:
        matches.length > 1
          ? `More than one cluster matches ${wanted}. Give more of its id.`
          : `This environment is in no cluster called ${wanted}. See \`t3 cluster list\`.`,
    });
  }
  return found;
});

const findEditableCluster = Effect.fn("cluster.findEditableCluster")(function* (
  clusters: Clusters.Clusters["Service"],
  wanted: string,
) {
  const cluster = yield* findCluster(clusters, wanted);
  if (cluster.managed) {
    return yield* new ClusterUsageError({
      detail: `${cluster.name} is set in this environment's clusters file. Change it there.`,
    });
  }
  return cluster;
});

const roleOf = (member: Pick<ClusterMember, "serve" | "reach" | "admit" | "kind">) =>
  [
    member.kind === "client"
      ? "client device"
      : member.serve && member.reach
        ? "server"
        : member.serve
          ? "server, provides only"
          : "server, reaches only",
    ...(member.admit ? ["may admit"] : []),
  ].join(", ");

const formatCluster = (cluster: Clusters.ClusterSummary) => {
  const standing =
    cluster.self === undefined
      ? "this environment was removed from it"
      : `this environment: ${roleOf(cluster.self)}`;
  const members = cluster.members.map((member) => {
    const mine = member.key === cluster.self?.key ? " (this environment)" : "";
    const where = member.urls.length > 0 ? `\n      ${member.urls.join(", ")}` : "";
    return `    ${member.label}${mine}: ${roleOf(member)}${where}`;
  });
  return [
    `${cluster.name} (${cluster.cluster})`,
    `  ${standing}${cluster.holdsCreatingKey ? ", holds the creating key" : ""}${cluster.managed ? ", from the clusters file" : ""}`,
    `  members' agents get at most ${cluster.offer} here`,
    ...(cluster.sharedFrom === undefined
      ? []
      : ["  here because a cluster this environment serves in is shared with it"]),
    ...cluster.sharedWith.map(
      (other) => `  shared with ${other.name}: its members reach the servers here`,
    ),
    ...members,
  ].join("\n");
};

const ClusterListJson = Schema.fromJsonString(Schema.Array(Schema.Unknown));
const encodeList = Schema.encodeEffect(ClusterListJson);

const reportLinks = (reports: ReadonlyArray<Clusters.ClusterReconcileReport>) =>
  reports
    .flatMap((report) => [
      ...(report.linked.length > 0
        ? [`Linked ${report.linked.length} member(s) of ${report.name}.`]
        : []),
      ...(report.unlinked.length > 0
        ? [`Dropped ${report.unlinked.length} link(s) ${report.name} no longer calls for.`]
        : []),
      ...report.failed.map(
        (failure) => `${report.name}: ${failure.environmentId}: ${failure.message}`,
      ),
    ])
    .join("\n");

const clusterCreateCommand = Command.make("create", {
  ...authLocationFlags,
  name: Argument.String("name").pipe(Argument.withDescription("What to call the cluster.")),
  url: urlFlag,
  offer: offerFlag,
}).pipe(
  Command.withDescription(
    "Start a trust cluster with this environment as its first member. Nothing else is in it until it redeems an invitation.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const created = yield* clusters.create({
          name: flags.name,
          offer: Option.getOrUndefined(flags.offer),
          advertise: flags.url.length > 0 ? flags.url : undefined,
        });
        yield* Console.log(
          `Created ${created.name} (${created.cluster}).\nInvite a machine with \`t3 cluster invite ${created.name}\`, or a phone or browser with \`--client\`.\n`,
        );
      }),
    ),
  ),
);

const clusterListCommand = Command.make("list", { ...authLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List this environment's trust clusters and their members."),
  Command.withHandler((flags) =>
    runWithClusters(
      flags,
      (clusters) =>
        Effect.gen(function* () {
          const all = yield* clusters.list;
          if (flags.json) {
            yield* Console.log(
              `${yield* encodeList(
                all.map((each) => ({
                  ...each,
                  joinedAt: DateTime.formatIso(each.joinedAt),
                  lastSyncedAt:
                    each.lastSyncedAt === undefined ? null : DateTime.formatIso(each.lastSyncedAt),
                })),
              )}\n`,
            );
            return;
          }
          yield* Console.log(
            all.length === 0
              ? "This environment is in no trust cluster.\n"
              : `${all.map(formatCluster).join("\n\n")}\n`,
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const clusterInviteCommand = Command.make("invite", {
  ...authLocationFlags,
  cluster: clusterArgument,
  client: Flag.Boolean("client").pipe(
    Flag.withDescription(
      "Invite a device that runs the app, such as a phone or a browser, instead of a machine that hosts an environment.",
    ),
    Flag.withDefault(false),
  ),
  provideOnly: Flag.Boolean("provide-only").pipe(
    Flag.withDescription(
      "The new machine lets the cluster's members in and gets access to none of them.",
    ),
    Flag.withDefault(false),
  ),
  reachOnly: Flag.Boolean("reach-only").pipe(
    Flag.withDescription("The new machine gets access to the members and lets none of them in."),
    Flag.withDefault(false),
  ),
  admit: Flag.Boolean("admit").pipe(
    Flag.withDescription("The new member may invite and remove members itself."),
    Flag.withDefault(false),
  ),
  access: Flag.Literals("access", AuthMcpClientAccess.literals).pipe(
    Flag.withDescription("The most the new machine's agents may do on other members."),
    Flag.withDefault("full-access" as const),
  ),
  forCluster: Flag.Boolean("for-cluster").pipe(
    Flag.withDescription(
      "An invitation for another cluster to share itself with: its servers join providing only, for a year unless --ttl says otherwise. Give it to `t3 cluster share` there.",
    ),
    Flag.withDefault(false),
  ),
  reusable: Flag.Boolean("reusable").pipe(
    Flag.withDescription(
      "Any number of members may use it until it expires, as a clusters file needs. Anyone who reads it can join.",
    ),
    Flag.withDefault(false),
  ),
  ttl: Flag.String("ttl").pipe(
    Flag.withSchema(DurationFromString),
    Flag.withDescription(
      "How long it can be used, for example `10m`, `1h` or `90d`. One hour unless given.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Make an invitation to a trust cluster. The invited machine or device joins by redeeming it, with this environment's server running.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (flags.provideOnly && flags.reachOnly) {
        return yield* new ClusterUsageError({
          detail: "Pass --provide-only or --reach-only, not both.",
        });
      }
      if (flags.forCluster && (flags.client || flags.reachOnly || flags.admit)) {
        return yield* new ClusterUsageError({
          detail: "--for-cluster invites another cluster's servers to provide, and nothing more.",
        });
      }
      if (flags.client && (flags.provideOnly || flags.admit)) {
        return yield* new ClusterUsageError({
          detail: "A client device reaches the cluster's servers and nothing more.",
        });
      }
      return yield* runWithClusters(flags, (clusters, here) =>
        Effect.gen(function* () {
          const cluster = yield* findCluster(clusters, flags.cluster);
          const invite = clusters.invite({
            cluster: cluster.cluster,
            kind: flags.client ? "client" : "server",
            serve: !flags.client && !flags.reachOnly,
            reach: !flags.provideOnly && !flags.forCluster,
            admit: flags.admit,
            access: flags.access,
            uses: flags.reusable || flags.forCluster ? null : 1,
            ttl: Option.getOrElse(flags.ttl, () =>
              flags.forCluster ? SHARE_INVITE_TTL : undefined,
            ),
          });
          // A cluster made or joined moments ago has no address yet; the running server adds it.
          const invited = yield* invite.pipe(
            Effect.catchIf(
              (error) => error.reason === "unreachable" && here.serverRunning,
              () =>
                Console.error(
                  "Waiting for this environment's server to announce its address.",
                ).pipe(
                  Effect.andThen(
                    invite.pipe(
                      Effect.retry({
                        while: (error) => error.reason === "unreachable",
                        schedule: Schedule.spaced(ROUTE_WAIT_STEP),
                        times: ROUTE_WAIT_TRIES,
                      }),
                    ),
                  ),
                ),
            ),
          );
          const how = flags.forCluster
            ? "On a machine that may admit in the other cluster: t3 cluster share <its cluster> - (paste the invitation on stdin)"
            : flags.client
              ? "In the app: Settings → Environments → Clusters → Join a cluster."
              : "On the other machine: t3 cluster join - (paste the invitation on stdin)";
          // A device scans it; stderr keeps stdout to the invitation alone.
          if (flags.client) yield* Console.error(`\n${renderTerminalQrCode(invited.token)}\n`);
          yield* Console.log(
            `${invited.token}\n\n${how}\n${flags.reusable || flags.forCluster ? "Reusable" : "Good for one member"} until ${DateTime.formatIso(invited.expiresAt)}. Take it back with \`t3 cluster revoke-invite ${invited.inviteId}\`.\n`,
          );
        }),
      );
    }),
  ),
);

const clusterInvitesCommand = Command.make("invites", {
  ...authLocationFlags,
  cluster: clusterArgument,
}).pipe(
  Command.withDescription("List the invitations made here that can still be used."),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const cluster = yield* findCluster(clusters, flags.cluster);
        const open = yield* clusters.invites(cluster.cluster);
        yield* Console.log(
          open.length === 0
            ? `No open invitations to ${cluster.name}.\n`
            : `${open
                .map(
                  (invite) =>
                    `${invite.inviteId}  ${roleOf({ ...invite, kind: invite.kind ?? "server" })}, ${invite.usesLeft === undefined ? "reusable" : `${invite.usesLeft} use(s) left`}, until ${DateTime.formatIso(invite.expiresAt)}`,
                )
                .join("\n")}\n`,
        );
      }),
    ),
  ),
);

const clusterRevokeInviteCommand = Command.make("revoke-invite", {
  ...authLocationFlags,
  inviteId: Argument.String("invite-id").pipe(
    Argument.withDescription("The invitation's id, from `t3 cluster invites`."),
  ),
}).pipe(
  Command.withDescription("End an invitation. Members it already admitted stay."),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const revoked = yield* clusters.revokeInvite(flags.inviteId);
        yield* Console.log(
          revoked ? "Ended that invitation.\n" : `No invitation ${flags.inviteId}.\n`,
        );
      }),
    ),
  ),
);

const readInvite = Effect.fn("cluster.readInvite")(function* (from: string) {
  if (from === "-") {
    return (yield* Stdio.Stdio.pipe(
      Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
    )).trim();
  }
  if (from.startsWith("@")) {
    const fs = yield* FileSystem.FileSystem;
    return (yield* fs.readFileString(yield* expandHomePath(from.slice(1)))).trim();
  }
  return from.trim();
});

const clusterJoinCommand = Command.make("join", {
  ...authLocationFlags,
  invite: Argument.String("invitation").pipe(
    Argument.withDescription(
      "The invitation from `t3 cluster invite`, `@<file>` to read it from a file, or - for stdin.",
    ),
  ),
  provideOnly: Flag.Boolean("provide-only").pipe(
    Flag.withDescription(
      "Let the cluster's members in without getting access to them, even if the invitation offers it.",
    ),
    Flag.withDefault(false),
  ),
  reachOnly: Flag.Boolean("reach-only").pipe(
    Flag.withDescription("Get access to the cluster's members without letting them in."),
    Flag.withDefault(false),
  ),
  url: urlFlag,
  offer: offerFlag,
}).pipe(
  Command.withDescription(
    "Join a trust cluster with an invitation. This environment finds every member, links the ones that serve, and lets in the ones that reach.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (flags.provideOnly && flags.reachOnly) {
        return yield* new ClusterUsageError({
          detail: "Pass --provide-only or --reach-only, not both.",
        });
      }
      const invite = yield* readInvite(flags.invite);
      return yield* runWithClusters(flags, (clusters) =>
        Effect.gen(function* () {
          const joined = yield* clusters.join({
            invite,
            provideOnly: flags.provideOnly,
            reachOnly: flags.reachOnly,
            offer: Option.getOrUndefined(flags.offer),
            advertise: flags.url.length > 0 ? flags.url : undefined,
          });
          const links = reportLinks(yield* clusters.reconcile);
          yield* Console.log(
            `Joined ${joined.name} as ${joined.self === undefined ? "a member" : roleOf(joined.self)}, with ${joined.members.length - 1} other member(s).\n${links.length > 0 ? `${links}\n` : ""}`,
          );
        }),
      );
    }),
  ),
);

const clusterShareCommand = Command.make("share", {
  ...authLocationFlags,
  cluster: clusterArgument,
  invite: Argument.String("invitation").pipe(
    Argument.withDescription(
      "An invitation made in the other cluster with `t3 cluster invite --for-cluster`, `@<file>`, or - for stdin.",
    ),
  ),
}).pipe(
  Command.withDescription(
    "Let another cluster's members reach this cluster's servers. Each server here joins that cluster providing only, so nothing there is reached from here. Every member of this cluster can read the invitation.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const invite = yield* readInvite(flags.invite);
      return yield* runWithClusters(flags, (clusters) =>
        Effect.gen(function* () {
          const cluster = yield* findCluster(clusters, flags.cluster);
          const shared = yield* clusters.share({ cluster: cluster.cluster, invite });
          const links = reportLinks(yield* clusters.reconcile);
          yield* Console.log(
            `Shared ${cluster.name} with ${shared.name}. Its servers join ${shared.name} as they hear of it.\n${links.length > 0 ? `${links}\n` : ""}`,
          );
        }),
      );
    }),
  ),
);

const clusterUnshareCommand = Command.make("unshare", {
  ...authLocationFlags,
  cluster: clusterArgument,
  other: Argument.String("other-cluster").pipe(
    Argument.withDescription("The cluster it is shared with: its name or id."),
  ),
}).pipe(
  Command.withDescription(
    "Stop sharing a cluster with another. Its servers leave the other cluster as they hear of it.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const cluster = yield* findCluster(clusters, flags.cluster);
        const ended = yield* clusters.unshare({ cluster: cluster.cluster, with: flags.other });
        if (ended) yield* clusters.reconcile;
        yield* Console.log(
          ended
            ? `${cluster.name} is no longer shared with ${flags.other}.\n`
            : `${cluster.name} is not shared with ${flags.other}.\n`,
        );
      }),
    ),
  ),
);

const clusterLeaveCommand = Command.make("leave", {
  ...authLocationFlags,
  cluster: clusterArgument,
}).pipe(
  Command.withDescription(
    "Leave a trust cluster: drop the links it gave this environment and tell the members to end theirs. Members this environment admitted stay.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const cluster = yield* findEditableCluster(clusters, flags.cluster);
        if (cluster.holdsCreatingKey && cluster.members.length > 1) {
          yield* Console.log(
            "This environment holds the cluster's creating key, which leaves with it. The other members carry on, and the ones that may admit can still add and remove members.",
          );
        }
        yield* clusters.leave(cluster.cluster);
        yield* Console.log(`Left ${cluster.name}.\n`);
      }),
    ),
  ),
);

const clusterRemoveCommand = Command.make("remove", {
  ...authLocationFlags,
  cluster: clusterArgument,
  member: Argument.String("member").pipe(
    Argument.withDescription("The member's name, environment id, or key."),
  ),
  distrust: Flag.Boolean("distrust").pipe(
    Flag.withDescription(
      "Also remove every member it admitted, as for a machine that was lost or broken into.",
    ),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Remove a member from a trust cluster. Every other member ends its access as it hears of it.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const cluster = yield* findCluster(clusters, flags.cluster);
        const removed = yield* clusters.remove({
          cluster: cluster.cluster,
          member: flags.member,
          distrust: flags.distrust,
        });
        yield* Console.log(
          `Removed ${removed.label} from ${cluster.name}. A member that is off hears of it when it next comes up.\n`,
        );
      }),
    ),
  ),
);

const clusterSetCommand = Command.make("set", {
  ...authLocationFlags,
  cluster: clusterArgument,
  url: urlFlag,
  offer: offerFlag,
}).pipe(
  Command.withDescription(
    "Change what this environment offers a trust cluster's members, or the addresses it announces.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const cluster = yield* findEditableCluster(clusters, flags.cluster);
        if (Option.isNone(flags.offer) && flags.url.length === 0) {
          return yield* new ClusterUsageError({ detail: "Pass --offer or --url." });
        }
        yield* clusters.configure({
          cluster: cluster.cluster,
          offer: Option.getOrUndefined(flags.offer),
          advertise: flags.url.length > 0 ? flags.url : undefined,
        });
        yield* Console.log(
          `Updated ${cluster.name}. This server applies the change on its next sync.\n`,
        );
      }),
    ),
  ),
);

const clusterSyncCommand = Command.make("sync", { ...authLocationFlags }).pipe(
  Command.withDescription(
    "Ask the members of this environment's trust clusters for news now, and bring its links in line.",
  ),
  Command.withHandler((flags) =>
    runWithClusters(flags, (clusters) =>
      Effect.gen(function* () {
        const reports = yield* clusters.reconcile;
        const links = reportLinks(reports);
        const heard = reports
          .map(
            (report) =>
              `${report.name}: ${report.member ? `heard from ${report.synced.length} member(s)` : "this environment was removed from it"}`,
          )
          .join("\n");
        yield* Console.log(
          reports.length === 0
            ? "This environment is in no trust cluster.\n"
            : `${heard}\n${links.length > 0 ? `${links}\n` : ""}`,
        );
      }),
    ),
  ),
);

export const clusterCommand = Command.make("cluster").pipe(
  Command.withDescription(
    "Trust clusters: groups of machines and devices that find and reach each other once each has joined.",
  ),
  Command.withSubcommands([
    clusterCreateCommand,
    clusterListCommand,
    clusterInviteCommand,
    clusterInvitesCommand,
    clusterRevokeInviteCommand,
    clusterJoinCommand,
    clusterShareCommand,
    clusterUnshareCommand,
    clusterLeaveCommand,
    clusterRemoveCommand,
    clusterSetCommand,
    clusterSyncCommand,
  ]),
);
