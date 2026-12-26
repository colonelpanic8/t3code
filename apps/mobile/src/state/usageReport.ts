import {
  connectionStatusTitle,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import type { UsageSummary } from "@t3tools/contracts/usage";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react-native";

/** What an environment that may read diagnostics reports for a usage window. */
export function environmentUsageReport(
  connection: EnvironmentConnectionPresentation,
  result: AsyncResult.AsyncResult<UsageSummary, unknown>,
) {
  const { phase } = connection;
  const isConnected = phase === "connected";
  const isConnecting = phase === "connecting";
  const summary = AsyncResult.getOrElse(result, () => null);
  return {
    // A query waits out a dropped connection, so only a connected one is still scanning.
    isPending: isConnected && result.waiting,
    isConnected,
    isConnecting,
    error:
      !isConnected && summary === null
        ? phase === "available"
          ? msg("This environment is not connected.")
          : connectionStatusTitle(connection)
        : result._tag === "Failure"
          ? msg("This environment could not report usage.")
          : !isConnected && !isConnecting && phase !== "reconnecting"
            ? msg("This environment is not connected.")
            : null,
    summary,
  };
}
