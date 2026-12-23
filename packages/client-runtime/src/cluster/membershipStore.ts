import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ClusterId, ClusterMemberKey, ClusterSignedRecord } from "@t3tools/contracts/cluster";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

export const StoredClusterMembership = Schema.Struct({
  cluster: ClusterId,
  /** What the invitation called the cluster, until its records name it. */
  name: Schema.String,
  /** The key this device joined with. */
  member: ClusterMemberKey,
  /** Exactly the records that count, each checked before it was kept. */
  records: Schema.Array(ClusterSignedRecord),
  /** Where the inviting member answered, for until members announce their own addresses. */
  seed: Schema.Struct({
    environmentId: EnvironmentId,
    urls: Schema.Array(Schema.String),
  }),
  /** The environments this cluster saved on this device. Leaving removes these and no others. */
  added: Schema.Array(EnvironmentId),
  joinedAt: Schema.Number,
  lastSyncedAt: Schema.optionalKey(Schema.Number),
});
export type StoredClusterMembership = typeof StoredClusterMembership.Type;
export type StoredClusterMemberships = ReadonlyArray<StoredClusterMembership>;

const Stored = Schema.fromJsonString(
  Schema.Struct({ memberships: Schema.Array(StoredClusterMembership) }),
);
const decodeStored = Schema.decodeUnknownExit(Stored);
const encodeStored = Schema.encodeSync(Stored);

export class ClusterMembershipStorageError extends Schema.TaggedError<ClusterMembershipStorageError>()(
  "ClusterMembershipStorageError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read or save this device's clusters.";
  }
}

export interface ClusterMembershipStoreShape {
  /** Stores `change(stored)` in one step and returns it. Returning `stored` itself only reads. */
  readonly update: (
    change: (stored: StoredClusterMemberships) => StoredClusterMemberships,
  ) => Effect.Effect<StoredClusterMemberships, ClusterMembershipStorageError>;
  /** Emits when another writer, such as another tab, changed what is stored. */
  readonly changes: Stream.Stream<void>;
}

/**
 * `modify` replaces the stored text with `next(stored)`, or keeps it when that is null. Text that
 * no longer decodes reads as empty. `changes` defaults to none, for a store with one writer.
 */
export function makeClusterMembershipStore(
  modify: (
    next: (stored: string | null) => string | null,
  ) => Effect.Effect<void, ClusterMembershipStorageError>,
  changes: Stream.Stream<void> = Stream.empty,
): ClusterMembershipStoreShape {
  // Platforms whose `modify` reads and writes in separate steps rely on this to not interleave.
  const lock = Semaphore.makeUnsafe(1);
  return {
    changes,
    update: (change) =>
      lock.withPermits(1)(
        Effect.suspend(() => {
          let result: StoredClusterMemberships = [];
          return modify((raw) => {
            const decoded = raw === null ? undefined : decodeStored(raw);
            const stored =
              decoded !== undefined && Exit.isSuccess(decoded) ? decoded.value.memberships : [];
            result = change(stored);
            return result === stored ? null : encodeStored({ memberships: result });
          }).pipe(Effect.map(() => result));
        }),
      ),
  };
}

export class ClusterMembershipStore extends Context.Reference<ClusterMembershipStoreShape>(
  "@t3tools/client-runtime/cluster/ClusterMembershipStore",
  {
    defaultValue: () => {
      let value: string | null = null;
      return makeClusterMembershipStore((next) =>
        Effect.sync(() => {
          value = next(value) ?? value;
        }),
      );
    },
  },
) {}
