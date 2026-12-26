import { createEnvironmentClusterAtoms } from "@t3tools/client-runtime/state/environmentClusters";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const environmentClusters = createEnvironmentClusterAtoms(connectionAtomRuntime);

/** The connected environments whose trust clusters this client may read. */
export function useClusterHosts() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.clusters === true,
  );
  const readable = useEnvironmentsWithScope(supported, AuthAccessReadScope);
  return supported.filter((environment) => readable.has(environment.environmentId));
}
