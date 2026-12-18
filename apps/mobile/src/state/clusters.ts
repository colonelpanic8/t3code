import { createDeviceClusterAtoms } from "@t3tools/client-runtime/state/clusters";

import { connectionAtomRuntime } from "../connection/runtime";

export const deviceClusters = createDeviceClusterAtoms(connectionAtomRuntime);
