import {
  type AuthClientMetadata,
  AuthMcpClientAccess,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  ClusterId,
  type ClusterExchangeGrant,
  type ClusterExchangeInput,
  type ClusterExchangeResult,
  ClusterRequestRefused,
} from "@t3tools/contracts/cluster";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import { narrowerClusterAccess } from "@t3tools/shared/cluster";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Clusters from "./Clusters.ts";

/** Long enough for the client to redeem it at this environment, and no longer. */
const CLIENT_PAIRING_TTL = Duration.minutes(3);

/**
 * What this environment gives the members of its clusters that ask: a client gets a pairing only
 * its own proof key can redeem, a server gets a link. Both are ordinary sessions, listed and
 * revocable in Sharing & access, and both end here when the membership behind them does.
 */
export class ClusterAccess extends Context.Service<
  ClusterAccess,
  {
    readonly exchange: (
      input: ClusterExchangeInput,
      client: AuthClientMetadata,
    ) => Effect.Effect<ClusterExchangeResult, ClusterRequestRefused | Clusters.ClusterError>;
    /** Ends what was given to anyone who is no longer a member that may reach this environment. */
    readonly enforce: Effect.Effect<number, Clusters.ClusterError>;
  }
>()("t3/cluster/ClusterAccess") {}

interface IssuedRow {
  readonly cluster_id: string;
  readonly member_key: string;
  readonly kind: "client" | "link";
  readonly ref: string;
  readonly pairing_link_id: string | null;
  readonly link_access: string | null;
}

const refuse = (reason: ClusterRequestRefused["reason"], message: string) =>
  new ClusterRequestRefused({ reason, message });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const grants = yield* Semaphore.make(1);
  const isAccess = Schema.is(AuthMcpClientAccess);
  const clientSubject = (cluster: string, member: string) =>
    `${EnvironmentAuth.CLUSTER_PAIRING_PREFIX}${cluster}:${member}`;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const clusters = yield* Clusters.Clusters;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const remoteAllowed = ManagedLimits.allowsRemoteClients(yield* ManagedPolicy.ManagedPolicy);
  const linksDisabled = remoteAllowed
    ? managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments")
    : "The managed policy does not allow remote clients.";

  const failStorage = (cause: unknown) =>
    Effect.logWarning("Trust cluster access storage failed", cause).pipe(
      Effect.andThen(
        Effect.fail(
          new Clusters.ClusterError({
            reason: "storage",
            message: "What this environment gave its cluster's members could not be read or saved.",
            cause,
          }),
        ),
      ),
    );
  const internal = (cause: unknown) => failStorage(cause);

  const end = Effect.fn("ClusterAccess.end")(function* (row: IssuedRow) {
    if (row.kind === "link") {
      yield* auth.revokeSession(AuthSessionId.make(row.ref));
    } else {
      if (row.pairing_link_id !== null) yield* auth.revokePairingLink(row.pairing_link_id);
      // This proof key may also have independent pairings, including in other clusters.
      const subject = clientSubject(row.cluster_id, row.member_key);
      for (const session of yield* auth.listSessions()) {
        if (session.subject === subject) yield* auth.revokeSession(session.sessionId);
      }
    }
    yield* sql`
      DELETE FROM cluster_issued_access
      WHERE cluster_id = ${row.cluster_id} AND member_key = ${row.member_key}
        AND kind = ${row.kind} AND ref = ${row.ref}
    `;
  }, Effect.catch(internal));

  const issuedTo = (cluster: ClusterId, memberKey: string, kind: IssuedRow["kind"]) =>
    sql<IssuedRow>`
      SELECT * FROM cluster_issued_access
      WHERE cluster_id = ${cluster} AND member_key = ${memberKey} AND kind = ${kind}
    `.pipe(Effect.catch(failStorage));

  const record = (row: IssuedRow) =>
    DateTime.now.pipe(
      Effect.flatMap(
        (now) => sql`
          INSERT INTO cluster_issued_access (
            cluster_id, member_key, kind, ref, pairing_link_id, link_access, issued_at
          ) VALUES (
            ${row.cluster_id}, ${row.member_key}, ${row.kind}, ${row.ref}, ${row.pairing_link_id},
            ${row.link_access}, ${DateTime.formatIso(now)}
          )
          ON CONFLICT (cluster_id, member_key, kind, ref) DO UPDATE SET
            pairing_link_id = excluded.pairing_link_id, link_access = excluded.link_access,
            issued_at = excluded.issued_at
        `,
      ),
      Effect.catch(failStorage),
    );

  const exchange: ClusterAccess["Service"]["exchange"] = Effect.fn("ClusterAccess.exchange")(
    function* (input, client) {
      const { request, membership, view } = yield* clusters.admitRequest(
        input.request,
        input.records,
      );
      const { payload } = request;
      if (payload.t !== "exchange") {
        return yield* refuse("invalid_request", "Not an exchange request.");
      }
      const cluster = payload.cluster;
      const selfKey = yield* clusters.memberKey;
      const self = view.members.find((member) => member.key === selfKey);
      const caller = view.members.find((member) => member.key === request.signer);
      if (caller === undefined) {
        return yield* refuse("not_a_member", "This environment does not know you in that cluster.");
      }
      if (self === undefined || !self.serve || self.environmentId === undefined) {
        return yield* refuse("unavailable", "This environment does not serve that cluster.");
      }
      if (!caller.reach) {
        return yield* refuse(
          "not_allowed",
          "Your membership lets this cluster's members reach you, not the other way round.",
        );
      }
      const name = view.name ?? membership.name;
      const unavailable = (error: { readonly message: string }) =>
        Effect.fail(refuse("unavailable", error.message));

      let grant: ClusterExchangeGrant["grant"];
      if (caller.kind === "client") {
        const previous = yield* issuedTo(cluster, caller.key, "client");
        for (const row of previous) {
          if (row.pairing_link_id !== null) {
            yield* auth.revokePairingLink(row.pairing_link_id).pipe(Effect.catch(internal));
          }
        }
        const issued = yield* auth
          .createPairingLink({
            subject: clientSubject(cluster, caller.key),
            scopes: AuthStandardClientScopes,
            ttl: CLIENT_PAIRING_TTL,
            label: `${payload.label} · ${name}`,
            // The member key is the device's proof key, so no other device can redeem this.
            proofKeyThumbprint: caller.key,
          })
          .pipe(
            Effect.catchTags({ ManagedPolicyRefusedError: unavailable }),
            Effect.catch(internal),
          );
        yield* record({
          cluster_id: cluster,
          member_key: caller.key,
          kind: "client",
          ref: caller.key,
          pairing_link_id: issued.id,
          link_access: null,
        }).pipe(Effect.onError(() => auth.revokePairingLink(issued.id).pipe(Effect.ignore)));
        grant = {
          as: "client",
          credential: issued.credential,
          expiresAt: Math.floor(issued.expiresAt.epochMilliseconds / 1_000),
        };
      } else {
        if (linksDisabled !== undefined) return yield* refuse("unavailable", linksDisabled);
        const ceilings: ReadonlyArray<AuthMcpClientAccess> = [
          caller.access,
          membership.offer,
          ...(maxRuntimeMode === undefined ? [] : [maxRuntimeMode]),
        ];
        const access = ceilings.reduce(narrowerClusterAccess, payload.access ?? "full-access");
        // One link per member: asking again replaces the last one.
        const previous = yield* issuedTo(cluster, caller.key, "link");
        const issued = yield* auth
          .issueMcpClientSession({
            label: `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${payload.label} · ${name}`,
            access,
            peerLink: true,
            client,
          })
          .pipe(Effect.catch(internal));
        yield* record({
          cluster_id: cluster,
          member_key: caller.key,
          kind: "link",
          ref: issued.sessionId,
          pairing_link_id: null,
          link_access: access,
        }).pipe(Effect.onError(() => auth.revokeSession(issued.sessionId).pipe(Effect.ignore)));
        yield* Effect.forEach(previous, end, { discard: true });
        grant = {
          as: "link",
          token: issued.token,
          access,
          expiresAt: Math.floor(issued.expiresAt.epochMilliseconds / 1_000),
        };
      }
      yield* Effect.logInfo("Gave a trust cluster member access", {
        cluster,
        member: caller.key,
        label: payload.label,
        as: grant.as,
      });
      return {
        response: yield* clusters.sign({
          t: "exchanged",
          cluster,
          re: payload.jti,
          environmentId: self.environmentId,
          grant,
        } satisfies ClusterExchangeGrant),
      };
    },
    Effect.uninterruptible,
    grants.withPermits(1),
  );

  const enforce: ClusterAccess["Service"]["enforce"] = Effect.gen(function* () {
    const rows = yield* sql<IssuedRow>`SELECT * FROM cluster_issued_access`.pipe(
      Effect.catch(failStorage),
    );
    if (rows.length === 0) return 0;
    const summaries = new Map(
      (yield* clusters.list).map((summary) => [summary.cluster as string, summary]),
    );
    const stale = rows.filter((row) => {
      const summary = summaries.get(row.cluster_id);
      const caller = summary?.members.find((member) => member.key === row.member_key);
      if (!summary?.self?.serve || !caller?.reach) return true;
      if (row.kind === "client") return !remoteAllowed || caller.kind !== "client";
      if (caller.kind !== "server" || linksDisabled !== undefined || !isAccess(row.link_access))
        return true;
      const ceiling = narrowerClusterAccess(
        narrowerClusterAccess(caller.access, summary.offer),
        maxRuntimeMode ?? "full-access",
      );
      return narrowerClusterAccess(row.link_access, ceiling) !== row.link_access;
    });
    yield* Effect.forEach(stale, end, { discard: true });
    if (stale.length > 0) {
      yield* Effect.logInfo("Ended access of former trust cluster members", {
        count: stale.length,
      });
    }
    return stale.length;
  }).pipe(grants.withPermits(1), Effect.withSpan("ClusterAccess.enforce"));

  return ClusterAccess.of({ exchange, enforce });
});

export const layer = Layer.effect(ClusterAccess, make);
