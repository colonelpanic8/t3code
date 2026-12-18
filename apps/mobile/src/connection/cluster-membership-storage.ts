import {
  ClusterMembershipStorageError,
  makeClusterMembershipStore,
} from "@t3tools/client-runtime/cluster";
import * as Effect from "effect/Effect";

import { writeFileAtomically } from "../lib/atomic-file";

async function membershipFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "cluster-memberships.json");
}

// This process is the file's only writer, so once read, memory matches the file.
let stored: string | null | undefined;
// An interrupted update's promise keeps running, so updates queue here rather than on the fiber.
let settled: Promise<void> = Promise.resolve();

/** A file outside the client cache, so clearing cached data does not leave the device's clusters. */
export const mobileClusterMembershipStore = makeClusterMembershipStore((next) =>
  Effect.tryPromise({
    try: () => {
      const update = settled.then(async () => {
        if (stored === undefined) {
          const file = await membershipFile();
          stored = file.exists ? await file.text() : null;
        }
        const value = next(stored);
        if (value === null) return;
        await writeFileAtomically(await membershipFile(), value);
        stored = value;
      });
      settled = update.catch(() => undefined);
      return update;
    },
    catch: (cause) => new ClusterMembershipStorageError({ cause }),
  }),
);
