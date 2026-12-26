import {
  ClusterMembershipStorageError,
  makeClusterMembershipStore,
} from "@t3tools/client-runtime/cluster";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const KEY = "t3code:cluster-memberships";

/** In localStorage, so tabs share one membership and clearing cached data keeps it. */
export const browserClusterMembershipStore = makeClusterMembershipStore(
  (next) =>
    Effect.try({
      try: () => {
        const value = next(window.localStorage.getItem(KEY));
        if (value !== null) window.localStorage.setItem(KEY, value);
      },
      catch: (cause) => new ClusterMembershipStorageError({ cause }),
    }),
  Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (event: StorageEvent) => {
          if (event.key === KEY || event.key === null) Queue.offerUnsafe(queue, undefined);
        };
        window.addEventListener("storage", listener);
        return listener;
      }),
      (listener) => Effect.sync(() => window.removeEventListener("storage", listener)),
    ).pipe(Effect.asVoid),
  ),
);
