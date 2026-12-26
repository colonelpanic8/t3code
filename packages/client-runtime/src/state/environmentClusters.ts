import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClusterId, ClusterInfo } from "@t3tools/contracts/cluster";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded } from "../rpc/client.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/**
 * The trust clusters an environment is a member of, managed through a connection to it. The
 * clusters this device joined as a client are `createDeviceClusterAtoms`.
 */
export function createEnvironmentClusterAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:clusters:list",
    tag: WS_METHODS.clustersList,
    staleTimeMs: 10_000,
  });
  const invites = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:clusters:invites",
    tag: WS_METHODS.clustersInvites,
    staleTimeMs: 10_000,
  });
  const refreshList = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => registry.refresh(list({ environmentId, input: {} })));
  const refreshInvites = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    cluster: ClusterId,
  ) => Effect.sync(() => registry.refresh(invites({ environmentId, input: { cluster } })));
  const refreshOnSuccess = {
    onSuccess: (
      { environmentId }: { readonly environmentId: EnvironmentId },
      registry: AtomRegistry.AtomRegistry,
    ) => refreshList(registry, environmentId),
  };
  const create = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:clusters:create",
    tag: WS_METHODS.clustersCreate,
    ...refreshOnSuccess,
  });
  /**
   * Every listed environment's clusters as it last answered, and whether this client may change
   * them there. Keyed by the environment ids joined with newlines.
   */
  const sources = Atom.family((environmentIds: string) =>
    Atom.make((get) =>
      environmentIds
        .split("\n")
        .filter((id) => id !== "")
        .map((id) => {
          const environmentId = EnvironmentId.make(id);
          const result = get(list({ environmentId, input: {} }));
          return {
            environmentId,
            clusters: AsyncResult.getOrElse(
              result,
              (): { readonly clusters: ReadonlyArray<ClusterInfo> } | null => null,
            )?.clusters,
            failed: result._tag === "Failure",
            canManage: get(create.permissionAtom(environmentId)),
          };
        }),
    ),
  );
  return {
    list,
    invites,
    sources,
    refreshList,
    create,
    join: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:join",
      tag: WS_METHODS.clustersJoin,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.invite.trim()]),
      },
      ...refreshOnSuccess,
    }),
    leave: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:leave",
      tag: WS_METHODS.clustersLeave,
      ...refreshOnSuccess,
    }),
    removeMember: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:remove-member",
      tag: WS_METHODS.clustersRemoveMember,
      ...refreshOnSuccess,
    }),
    /** Its answer holds the invitation's secret, shown once: never cached. */
    invite: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:invite",
      tag: WS_METHODS.clustersInvite,
      onSuccess: ({ environmentId, input }, registry) =>
        refreshInvites(registry, environmentId, input.cluster),
    }),
    /** `cluster` names whose open invitations to read again; the server is sent the id alone. */
    revokeInvite: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:revoke-invite",
      tag: WS_METHODS.clustersRevokeInvite,
      execute: (input: { readonly inviteId: string; readonly cluster: ClusterId }) =>
        requestGuarded(WS_METHODS.clustersRevokeInvite, { inviteId: input.inviteId }),
      onSuccess: ({ environmentId, input }, registry) =>
        refreshInvites(registry, environmentId, input.cluster),
    }),
    share: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:share",
      tag: WS_METHODS.clustersShare,
      ...refreshOnSuccess,
    }),
    unshare: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:unshare",
      tag: WS_METHODS.clustersUnshare,
      ...refreshOnSuccess,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:configure",
      tag: WS_METHODS.clustersConfigure,
      ...refreshOnSuccess,
    }),
    sync: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:clusters:sync",
      tag: WS_METHODS.clustersSync,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
      ...refreshOnSuccess,
    }),
  };
}
