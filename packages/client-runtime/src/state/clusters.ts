import type { ClusterId } from "@t3tools/contracts/cluster";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import * as DeviceClusters from "../cluster/deviceClusters.ts";
import { createAtomCommandScheduler, createRuntimeCommand } from "./runtime.ts";

export function createDeviceClusterAtoms<R, E>(
  runtime: Atom.AtomRuntime<DeviceClusters.DeviceClusters | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const stateAtom = runtime.atom(
    Stream.unwrap(
      DeviceClusters.DeviceClusters.pipe(
        Effect.map((clusters) => SubscriptionRef.changes(clusters.state)),
      ),
    ),
    { initialValue: DeviceClusters.EMPTY_DEVICE_CLUSTERS_STATE },
  );
  const stateValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(stateAtom), () => DeviceClusters.EMPTY_DEVICE_CLUSTERS_STATE),
  ).pipe(Atom.withLabel("device-clusters-value"));

  const join = createRuntimeCommand(runtime, {
    label: "device-clusters:join",
    scheduler,
    concurrency: {
      mode: "singleFlight",
      key: (input: DeviceClusters.JoinClusterInput) => input.invite.trim(),
    },
    execute: (input: DeviceClusters.JoinClusterInput) =>
      DeviceClusters.DeviceClusters.pipe(Effect.flatMap((clusters) => clusters.join(input))),
  });
  const sync = createRuntimeCommand(runtime, {
    label: "device-clusters:sync",
    scheduler,
    concurrency: { mode: "singleFlight", key: (cluster: ClusterId) => cluster },
    execute: (cluster: ClusterId) =>
      DeviceClusters.DeviceClusters.pipe(Effect.flatMap((clusters) => clusters.sync(cluster))),
  });
  const leave = createRuntimeCommand(runtime, {
    label: "device-clusters:leave",
    scheduler,
    concurrency: { mode: "singleFlight", key: (cluster: ClusterId) => cluster },
    execute: (cluster: ClusterId) =>
      DeviceClusters.DeviceClusters.pipe(Effect.flatMap((clusters) => clusters.leave(cluster))),
  });

  return { stateAtom, stateValueAtom, join, sync, leave };
}
