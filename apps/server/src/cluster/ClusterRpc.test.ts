import { WS_METHODS } from "@t3tools/contracts/rpc";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ClusterRpc from "./ClusterRpc.ts";
import { serveMember } from "./Clusters.testkit.ts";

const serve = (id: string, label: string) =>
  serveMember(descriptorOf(`environment-${id}`, label)).pipe(
    Effect.map((member) => ({
      ...member,
      rpc: ClusterRpc.makeHandlers(member.clusters, member.access),
    })),
  );

it.live("a client manages its environment's clusters, and what it changes takes hold at once", () =>
  Effect.gen(function* () {
    const [alpha, bravo, charlie] = yield* Effect.all([
      serve("a", "Alpha"),
      serve("b", "Bravo"),
      serve("c", "Charlie"),
    ]);
    const created = yield* alpha.rpc[WS_METHODS.clustersCreate]({ name: "personal" });
    expect(created).toMatchObject({ standing: "member", canAdmit: true, managed: false });
    expect(created.members.map((member) => [member.label, member.self])).toEqual([["Alpha", true]]);
    const { cluster } = created;

    const invited = yield* alpha.rpc[WS_METHODS.clustersInvite]({
      cluster,
      for: "server",
      role: "provideOnly",
    });
    expect((yield* alpha.rpc[WS_METHODS.clustersInvites]({ cluster })).invites).toMatchObject([
      { inviteId: invited.inviteId, kind: "server", serve: true, reach: false, usesLeft: 1 },
    ]);

    const joined = yield* bravo.rpc[WS_METHODS.clustersJoin]({ invite: invited.token });
    expect(joined.canAdmit).toBe(false);
    expect(joined.members.find((member) => member.self)).toMatchObject({
      label: "Bravo",
      serve: true,
      reach: false,
    });
    const { clusters: seen } = yield* alpha.rpc[WS_METHODS.clustersSync]();
    expect(seen[0]?.members.map((member) => member.label).toSorted()).toEqual(["Alpha", "Bravo"]);
    expect((yield* alpha.links.names).map((name) => name.label)).toEqual(["Bravo"]);
    expect(yield* bravo.links.names).toEqual([]);
    expect((yield* alpha.rpc[WS_METHODS.clustersInvites]({ cluster })).invites).toEqual([]);

    const refused = yield* bravo.rpc[WS_METHODS.clustersInvite]({ cluster, for: "client" }).pipe(
      Effect.flip,
    );
    expect(refused).toMatchObject({ _tag: "ClusterManageError", reason: "not_allowed" });

    const bravoKey = joined.members.find((member) => member.self)!.key;
    yield* alpha.rpc[WS_METHODS.clustersRemoveMember]({
      cluster,
      member: bravoKey,
      distrust: false,
    });
    expect(yield* alpha.links.names).toEqual([]);
    expect(
      (yield* alpha.rpc[WS_METHODS.clustersList]()).clusters[0]?.members.map(
        (member) => member.label,
      ),
    ).toEqual(["Alpha"]);
    expect((yield* bravo.rpc[WS_METHODS.clustersSync]()).clusters).toMatchObject([
      { cluster, standing: "ended" },
    ]);

    const reusable = yield* alpha.rpc[WS_METHODS.clustersInvite]({
      cluster,
      for: "server",
      reusable: true,
    });
    yield* charlie.clusters.join({ invite: reusable.token, managed: true });
    const kept = yield* charlie.rpc[WS_METHODS.clustersLeave]({ cluster }).pipe(Effect.flip);
    expect(kept).toMatchObject({ _tag: "ClusterManageError", reason: "not_allowed" });
    expect((yield* charlie.rpc[WS_METHODS.clustersList]()).clusters).toMatchObject([
      { cluster, standing: "member", managed: true },
    ]);
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
);
