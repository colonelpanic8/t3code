import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";
import type { ClusterSummary } from "./deviceClusters.ts";

export interface ClusterStatus {
  readonly tone: "ok" | "idle" | "problem";
  readonly text: string;
}

/** Where this device stands with a cluster, in a sentence. */
export function clusterStatus(cluster: ClusterSummary, resolve: M = mSource): ClusterStatus {
  if (cluster.standing === "ended") {
    return {
      tone: "problem",
      text: resolve(
        msg(
          "This device is no longer in this cluster. Remove it to also remove the machines it added.",
        ),
      ),
    };
  }
  if (cluster.problem !== undefined) {
    return {
      tone: "problem",
      text: errorDisplayMessage(cluster.problem, resolve) ?? cluster.problem.message,
    };
  }
  const serving = cluster.members.filter((member) => member.connection !== undefined);
  if (serving.length === 0) {
    return {
      tone: "idle",
      text: resolve(msg("No machine in this cluster is sharing itself yet.")),
    };
  }
  return serving.every((member) => member.connection === "connected")
    ? {
        tone: "ok",
        text: resolve(msg("This device is connected to every machine in this cluster.")),
      }
    : {
        tone: "idle",
        text: resolve(msg("This device is not connected to every machine in this cluster.")),
      };
}
