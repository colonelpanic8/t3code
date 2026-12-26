import type { ServerDirectEndpoint } from "@t3tools/contracts/server";
import { isTailnetHost } from "@t3tools/shared/hostClassification";
import {
  isTailscaleIpv4Address,
  readTailscaleStatus,
  type TailscaleStatus,
} from "@t3tools/tailscale";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ClusterAccess from "./ClusterAccess.ts";
import * as Clusters from "./Clusters.ts";
import * as ClustersFile from "./ClustersFile.ts";

/** How often stored records are looked at for a change made by a peer or a command. */
const LOOK_EVERY = Duration.seconds(30);
/** How often members are asked for news when nothing changed here. */
const ASK_EVERY = Duration.minutes(5);

/** A bare shared IPv4 address cannot establish that a peer is on the tailnet. */
export const clusterRoutes = (
  found: ReadonlyArray<ServerDirectEndpoint>,
  status: TailscaleStatus | undefined,
) => {
  const https = new Set<string>();
  const tailnet = new Set<string>();
  for (const endpoint of found) {
    const url = new URL(endpoint.httpBaseUrl);
    if (url.protocol === "https:") {
      https.add(url.origin);
      continue;
    }
    if (endpoint.kind !== "tailnet" || url.protocol !== "http:") continue;
    if (
      status?.running !== false &&
      status?.magicDnsName &&
      isTailnetHost(status.magicDnsName) &&
      status.tailnetIpv4Addresses.includes(url.hostname)
    ) {
      url.hostname = status.magicDnsName;
    }
    if (isTailnetHost(url.hostname)) tailnet.add(url.origin);
  }
  return [...https, ...tailnet];
};

export const layerAdvertisedUrls = Layer.effect(
  Clusters.AdvertisedUrls,
  Effect.gen(function* () {
    const endpoints = yield* DirectEndpoints.DirectEndpoints;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Effect.gen(function* () {
      const found = yield* endpoints.resolve();
      const needsName = found.some(
        (endpoint) =>
          endpoint.kind === "tailnet" &&
          isTailscaleIpv4Address(new URL(endpoint.httpBaseUrl).hostname),
      );
      const status = needsName
        ? yield* readTailscaleStatus.pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
      return clusterRoutes(found, status);
    });
  }),
);

/**
 * Keeps this environment's clusters current while its server runs: a change stored by a peer's
 * request or a `t3 cluster` command is acted on at the next look, and members are asked for
 * news every few minutes regardless.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const clusters = yield* Clusters.Clusters;
    const access = yield* ClusterAccess.ClusterAccess;
    const file = yield* ClustersFile.ClustersFile;
    let seen: string | undefined;
    let askedAt = 0;
    const look = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const print = yield* clusters.fingerprint;
      if (print === seen && now - askedAt < Duration.toMillis(ASK_EVERY)) return;
      yield* file.apply;
      yield* access.enforce;
      const reports = yield* clusters.reconcile;
      yield* access.enforce;
      for (const report of reports) {
        if (report.linked.length + report.unlinked.length + report.failed.length === 0) continue;
        yield* Effect.logInfo("Kept a trust cluster's links", {
          cluster: report.name,
          linked: report.linked,
          unlinked: report.unlinked,
          failed: report.failed,
        });
      }
      seen = yield* clusters.fingerprint;
      askedAt = now;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not keep this environment's trust clusters current", {
              cause,
            }),
      ),
    );
    yield* ServerActivation.forkParked(look.pipe(Effect.repeat(Schedule.spaced(LOOK_EVERY))));
  }),
);
