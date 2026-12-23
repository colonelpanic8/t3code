import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentClusterAtoms } from "@t3tools/client-runtime/state/environmentClusters";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";
import { useEnvironmentsWithScope } from "./session";
import { useRemoteConnectionStatus } from "./use-remote-environment-registry";

export const environmentClusters = createEnvironmentClusterAtoms(connectionAtomRuntime);

/** The connected environments whose trust clusters this app may read. */
export function useClusterHosts() {
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const supported = connectedEnvironments.filter(
    (environment) =>
      environment.connectionState === "connected" &&
      configs.get(environment.environmentId)?.environment.capabilities.clusters === true,
  );
  const readable = useEnvironmentsWithScope(supported, AuthAccessReadScope);
  return supported
    .filter((environment) => readable.has(environment.environmentId))
    .map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.environmentLabel,
    }));
}
