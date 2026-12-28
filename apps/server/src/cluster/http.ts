import type { ClusterRequestRefused } from "@t3tools/contracts/cluster";
import { EnvironmentHttpInternalServerError } from "@t3tools/contracts/environmentConnectHttp";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { deriveAuthClientMetadata } from "../auth/utils.ts";
import * as ClusterAccess from "./ClusterAccess.ts";
import * as Clusters from "./Clusters.ts";

// The answers carry records and credentials.
const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

const answered = <A>(effect: Effect.Effect<A, ClusterRequestRefused | Clusters.ClusterError>) =>
  noStore.pipe(
    Effect.andThen(effect),
    Effect.catchTags({
      ClusterError: (cause) =>
        Effect.logError("A trust cluster request failed here.", { cause }).pipe(
          Effect.andThen(
            Effect.fail(
              new EnvironmentHttpInternalServerError({
                message: "The cluster request could not be handled.",
              }),
            ),
          ),
        ),
    }),
  );

/**
 * No session is read here. Each request is signed by the asking member's key and checked
 * against the cluster's records, so a caller that is not a member learns nothing.
 */
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "cluster",
  Effect.fnUntraced(function* (handlers) {
    const clusters = yield* Clusters.Clusters;
    const access = yield* ClusterAccess.ClusterAccess;
    return handlers
      .handle(
        "join",
        Effect.fn("environment.cluster.join")((args) =>
          answered(clusters.answerJoin(args.payload)),
        ),
      )
      .handle(
        "sync",
        Effect.fn("environment.cluster.sync")((args) =>
          answered(clusters.answerSync(args.payload)),
        ),
      )
      .handle(
        "exchange",
        Effect.fn("environment.cluster.exchange")(function* (args) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* answered(
            access.exchange(args.payload, {
              ...deriveAuthClientMetadata({ request }),
              deviceType: "bot",
            }),
          );
        }),
      );
  }),
);
