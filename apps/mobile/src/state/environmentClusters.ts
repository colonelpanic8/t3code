import { createEnvironmentClusterAtoms } from "@t3tools/client-runtime/state/environmentClusters";

import { connectionAtomRuntime } from "../connection/runtime";

export const environmentClusters = createEnvironmentClusterAtoms(connectionAtomRuntime);
