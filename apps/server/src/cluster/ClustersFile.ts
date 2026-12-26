import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { ClusterId } from "@t3tools/contracts/cluster";
import { decodeClusterInvite } from "@t3tools/shared/cluster";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import * as Clusters from "./Clusters.ts";

/**
 * The clusters this environment is told to be in. An invitation is a secret, so it can be kept
 * in a file of its own (`inviteFile`) while this file stays readable.
 */
export const ClustersFileContent = Schema.Struct({
  clusters: Schema.Array(
    Schema.Struct({
      invite: Schema.optionalKey(Schema.String),
      inviteFile: Schema.optionalKey(Schema.String),
      provideOnly: Schema.optionalKey(Schema.Boolean),
      reachOnly: Schema.optionalKey(Schema.Boolean),
      offer: Schema.optionalKey(AuthMcpClientAccess),
      urls: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
});
const decodeContent = Schema.decodeEffect(Schema.fromJsonString(ClustersFileContent));

const clustersFileConfig = Config.String("T3CODE_CLUSTERS_FILE").pipe(Config.option);

/** Joins and leaves clusters so this environment's memberships match its clusters file. */
export class ClustersFile extends Context.Service<
  ClustersFile,
  {
    /** The file in use. It need not exist. */
    readonly path: string;
    /** Never fails: a file that cannot be followed is logged and tried again later. */
    readonly apply: Effect.Effect<void>;
  }
>()("t3/cluster/ClustersFile") {}

const sameUrls = (left: ReadonlyArray<string> | undefined, right: ReadonlyArray<string>) =>
  left !== undefined && left.length === right.length && left.every((url, at) => url === right[at]);

const make = Effect.gen(function* () {
  const clusters = yield* Clusters.Clusters;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const configured = yield* clustersFileConfig.pipe(Effect.orElseSucceed(() => Option.none()));
  const expand = (input: string) =>
    expandHomePath(input).pipe(Effect.provideService(Path.Path, path));
  const filePath = Option.isSome(configured)
    ? path.resolve(yield* expand(configured.value))
    : path.join(config.stateDir, "clusters.json");

  const apply = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(filePath))) return;
    const content = yield* fileSystem.readFileString(filePath).pipe(Effect.flatMap(decodeContent));
    const held = new Map((yield* clusters.list).map((summary) => [summary.cluster, summary]));
    const wanted = new Set<ClusterId>();
    let unread = 0;
    for (const entry of content.clusters) {
      const token =
        entry.invite ??
        (entry.inviteFile === undefined
          ? undefined
          : yield* expand(entry.inviteFile).pipe(
              Effect.flatMap((file) => fileSystem.readFileString(file)),
              Effect.map((text) => text.trim()),
              Effect.orElseSucceed(() => undefined),
            ));
      const invite = token === undefined ? Option.none() : decodeClusterInvite(token);
      if (token === undefined || Option.isNone(invite)) {
        unread += 1;
        yield* Effect.logWarning("A clusters file entry has no readable invitation", {
          file: filePath,
          inviteFile: entry.inviteFile,
        });
        continue;
      }
      const { cluster, name } = invite.value;
      wanted.add(cluster);
      const membership = held.get(cluster);
      // A membership that ended stays ended: being removed is not undone by the file.
      if (membership === undefined) {
        yield* clusters
          .join({
            invite: token,
            provideOnly: entry.provideOnly,
            reachOnly: entry.reachOnly,
            offer: entry.offer,
            advertise: entry.urls,
            managed: true,
          })
          .pipe(
            Effect.tap(() =>
              Effect.logInfo("Joined a trust cluster from the clusters file", { name }),
            ),
            Effect.catch((error) =>
              Effect.logWarning("Could not join a trust cluster from the clusters file", {
                name,
                reason: error.reason,
                message: error.message,
              }),
            ),
          );
        continue;
      }
      const offer = entry.offer !== undefined && entry.offer !== membership.offer;
      const urls = entry.urls !== undefined && !sameUrls(membership.advertise, entry.urls);
      if (offer || urls) {
        yield* clusters.configure({
          cluster,
          ...(offer ? { offer: entry.offer } : {}),
          ...(urls ? { advertise: entry.urls } : {}),
        });
      }
    }
    // An invitation that could not be read names no cluster, so nothing is left on its account.
    if (unread > 0) return;
    for (const membership of held.values()) {
      if (!membership.managed || wanted.has(membership.cluster)) continue;
      yield* clusters.leave(membership.cluster);
      yield* Effect.logInfo("Left a trust cluster the clusters file no longer names", {
        name: membership.name,
      });
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not follow the clusters file", { file: filePath, cause }),
    ),
    Effect.withSpan("ClustersFile.apply"),
  );

  return ClustersFile.of({ path: filePath, apply });
});

export const layer = Layer.effect(ClustersFile, make);
