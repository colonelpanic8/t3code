import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ClusterAccess from "./ClusterAccess.ts";
import * as Clusters from "./Clusters.ts";
import * as ClustersFile from "./ClustersFile.ts";

/** How often stored records are looked at for a change made by a peer or a command. */
const LOOK_EVERY = Duration.seconds(30);
/** How often members are asked for news when nothing changed here. */
const ASK_EVERY = Duration.minutes(5);

const rank = (endpoint: { readonly kind: string; readonly httpBaseUrl: string }) =>
  endpoint.kind !== "tailnet" ? 2 : endpoint.httpBaseUrl.startsWith("https:") ? 0 : 1;

/** Announces the addresses this server answers at, a tailnet name before a bare address. */
export const layerAdvertisedUrls = Layer.effect(
  Clusters.AdvertisedUrls,
  DirectEndpoints.DirectEndpoints.pipe(
    Effect.map((endpoints) =>
      endpoints
        .resolve()
        .pipe(
          Effect.map((found) => [
            ...new Set(
              found
                .toSorted((left, right) => rank(left) - rank(right))
                .map((endpoint) => new URL(endpoint.httpBaseUrl).origin),
            ),
          ]),
        ),
    ),
  ),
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
