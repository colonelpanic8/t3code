import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";
import type { ClusterMemberSummary, ClusterSummary } from "./deviceClusters.ts";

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

/** What a cluster member is to this device, in a sentence. */
export function clusterMemberStatus(
  member: ClusterMemberSummary,
  resolve: M = mSource,
): ClusterStatus {
  if (member.self) return { tone: "ok", text: resolve(msg("This device")) };
  if (member.connection === "connected") {
    return {
      tone: "ok",
      text: resolve(msg({ context: "a machine this app is connected to" })`Connected`),
    };
  }
  if (member.problem !== undefined) {
    return {
      tone: "problem",
      text: errorDisplayMessage(member.problem, resolve) ?? member.problem.message,
    };
  }
  if (member.connection === "removed") {
    return {
      tone: "idle",
      text: resolve(msg("Removed from this app. Sync now to add it back.")),
    };
  }
  if (member.connection === "pending") {
    return { tone: "idle", text: resolve(msg("Not connected yet.")) };
  }
  return member.kind === "server"
    ? {
        tone: "idle",
        text: resolve(msg("A machine that does not share itself with this cluster.")),
      }
    : { tone: "idle", text: resolve(msg("Another device in this cluster.")) };
}
