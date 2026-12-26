import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClusterId } from "@t3tools/contracts/cluster";
import {
  decodeClusterInvite,
  readClusterExchangeGrant,
  signClusterRecordNow,
} from "@t3tools/shared/cluster";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";

import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import { clusterRoutes } from "./ClusterKeeper.ts";
import { makeClientDevice, serveMember, type ServedMember } from "./Clusters.testkit.ts";

const serve = (id: string, label: string) => serveMember(descriptorOf(`environment-${id}`, label));

/** Each member exchanges records, keeps its links and ends stale access, as its server does on a timer. */
const settle = (...members: ReadonlyArray<ServedMember>) =>
  Effect.forEach(
    [...members, ...members],
    (member) => member.clusters.reconcile.pipe(Effect.andThen(member.access.enforce)),
    { discard: true },
  );

const linkedTo = (member: ServedMember) =>
  member.links.names.pipe(Effect.map((names) => names.map((name) => name.label).toSorted()));

const membersOf = (member: ServedMember, cluster: ClusterId) =>
  member.clusters
    .get(cluster)
    .pipe(Effect.map((summary) => summary.members.map((each) => each.label).toSorted()));

const serverInvite = (
  member: ServedMember,
  cluster: ClusterId,
  options: { readonly admit?: boolean; readonly uses?: number | null } = {},
) =>
  member.clusters
    .invite({
      cluster,
      kind: "server",
      serve: true,
      reach: true,
      admit: options.admit ?? false,
      access: "full-access",
      uses: options.uses,
    })
    .pipe(Effect.map((invite) => invite.token));

const run = <A, E, R>(effect: Effect.Effect<A, E, R | HttpClient.HttpClient | Scope.Scope>) =>
  Effect.scoped(effect).pipe(Effect.provide(FetchHttpClient.layer));

it("announces only usable routes, matching a bare tailnet address to this server's DNS name", () => {
  const found = [
    { kind: "tailnet", httpBaseUrl: "http://100.70.0.8:45123/" },
    { kind: "tailnet", httpBaseUrl: "http://100.70.0.9:45124/" },
    { kind: "lan", httpBaseUrl: "http://192.168.1.7:45123/" },
    { kind: "tailnet", httpBaseUrl: "https://alpha.example.ts.net/" },
  ] as const;
  const status = {
    running: true,
    magicDnsName: "alpha.example.ts.net",
    tailnetIpv4Addresses: ["100.70.0.8"],
    httpsServeEnabled: true,
  };
  expect(clusterRoutes(found, status)).toEqual([
    "https://alpha.example.ts.net",
    "http://alpha.example.ts.net:45123",
  ]);
  expect(clusterRoutes(found, undefined)).toEqual(["https://alpha.example.ts.net"]);
  expect(clusterRoutes(found, { ...status, running: false })).toEqual([
    "https://alpha.example.ts.net",
  ]);
});

it.live("members that never met find and link each other through the cluster", () =>
  run(
    Effect.gen(function* () {
      const [a, b, c] = yield* Effect.all([
        serve("a", "Alpha"),
        serve("b", "Bravo"),
        serve("c", "Charlie"),
      ]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });

      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster, { admit: true }) });
      // Bravo admits Charlie. Alpha has never heard of Charlie, nor Charlie of Alpha's address.
      yield* settle(a, b);
      yield* c.clusters.join({ invite: yield* serverInvite(b, cluster) });
      yield* settle(a, b, c);

      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(yield* membersOf(c, cluster)).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(yield* linkedTo(a)).toEqual(["Bravo", "Charlie"]);
      expect(yield* linkedTo(b)).toEqual(["Alpha", "Charlie"]);
      expect(yield* linkedTo(c)).toEqual(["Alpha", "Bravo"]);
      // Each link is an ordinary session where it lands, one per member.
      expect((yield* a.linkSessions).map((session) => session.client.label).toSorted()).toEqual([
        "T3 Code · Bravo · personal",
        "T3 Code · Charlie · personal",
      ]);

      // Settling again changes nothing: no link is made twice.
      const before = yield* a.links.tokenNames;
      yield* settle(a, b, c);
      expect(yield* a.links.tokenNames).toEqual(before);
      expect(yield* a.linkSessions).toHaveLength(2);
    }),
  ),
);

it.live("an address that does not answer does not make a member's link over and over", () =>
  run(
    Effect.gen(function* () {
      const [a, b] = yield* Effect.all([serve("a", "Alpha"), serve("b", "Bravo")]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster) });
      yield* b.clusters.configure({ cluster, advertise: [b.url, "http://127.0.0.1:1"] });
      yield* settle(a, b);
      expect((yield* a.links.list).map((link) => link.urls)).toEqual([[b.url]]);

      const before = yield* a.links.tokenNames;
      yield* settle(a, b);
      expect(yield* a.links.tokenNames).toEqual(before);
      expect(yield* b.linkSessions).toHaveLength(1);
    }),
  ),
);

it.live("nothing enters a cluster without an invitation it redeems itself", () =>
  run(
    Effect.gen(function* () {
      const [a, b, outsider] = yield* Effect.all([
        serve("a", "Alpha"),
        serve("b", "Bravo"),
        serve("x", "Outsider"),
      ]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      const invite = yield* serverInvite(a, cluster);
      yield* b.clusters.join({ invite });

      // An invitation admits one machine unless it says otherwise.
      const reused = yield* outsider.clusters.join({ invite }).pipe(Effect.flip);
      expect(reused).toMatchObject({ reason: "refused" });
      expect(yield* outsider.clusters.list).toEqual([]);

      // A device that only knows the cluster's id learns nothing about its members.
      const stranger = yield* makeClientDevice("Stranger");
      const refused = yield* stranger.sync(a, cluster).pipe(Effect.flip);
      expect(refused).toMatchObject({ reason: "not_a_member" });
      const noAccess = yield* stranger.exchange(a, cluster).pipe(Effect.flip);
      expect(noAccess).toMatchObject({ reason: "not_a_member" });

      // A member that may not admit cannot invite.
      expect(yield* serverInvite(b, cluster).pipe(Effect.flip)).toMatchObject({
        reason: "not_allowed",
      });
      yield* settle(a, b);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo"]);
    }),
  ),
);

it.live("a policy allowing only local clients also blocks inbound cluster links", () =>
  run(
    Effect.gen(function* () {
      const a = yield* serveMember(descriptorOf("environment-a", "Alpha"), {
        schemaVersion: 1,
        organization: "Example",
        limits: { clients: ["desktop"] },
      });
      const b = yield* serve("b", "Bravo");
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster) });
      yield* settle(a, b);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo"]);
      expect(yield* linkedTo(b)).toEqual([]);
      expect(yield* a.linkSessions).toEqual([]);
    }),
  ),
);

it.live("a member that only provides is reached and reaches nobody", () =>
  run(
    Effect.gen(function* () {
      const [a, dad] = yield* Effect.all([serve("a", "Alpha"), serve("dad", "Dad")]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      const joined = yield* dad.clusters.join({
        invite: yield* serverInvite(a, cluster, { admit: true }),
        provideOnly: true,
        offer: "approval-required",
      });
      expect(joined.self).toMatchObject({ serve: true, reach: false, admit: false });
      yield* settle(a, dad);

      expect(yield* linkedTo(a)).toEqual(["Dad"]);
      expect(yield* linkedTo(dad)).toEqual([]);
      expect(yield* a.linkSessions).toEqual([]);
      // Dad chose how much a member's link gets on his machine.
      expect((yield* a.links.list).map((link) => link.access)).toEqual(["approval-required"]);

      yield* dad.clusters.configure({ cluster, offer: "read-only" });
      yield* dad.access.enforce;
      expect(yield* dad.linkSessions).toHaveLength(0);
      yield* settle(dad, a);
      expect((yield* a.links.list).map((link) => link.access)).toEqual(["read-only"]);
      expect(yield* dad.linkSessions).toHaveLength(1);
    }),
  ),
);

it.live(
  "removing a member ends its links both ways and spreads to members that did not see it",
  () =>
    run(
      Effect.gen(function* () {
        const [a, b, c] = yield* Effect.all([
          serve("a", "Alpha"),
          serve("b", "Bravo"),
          serve("c", "Charlie"),
        ]);
        const { cluster } = yield* a.clusters.create({ name: "personal" });
        const invite = yield* serverInvite(a, cluster, { uses: 2 });
        yield* b.clusters.join({ invite });
        yield* c.clusters.join({ invite });
        yield* settle(a, b, c);
        expect(yield* c.linkSessions).toHaveLength(2);

        yield* a.clusters.remove({ cluster, member: "Bravo", distrust: false });
        // Charlie hears of the removal from Alpha alone; Bravo is not asked.
        yield* settle(a, c);

        expect(yield* membersOf(c, cluster)).toEqual(["Alpha", "Charlie"]);
        expect(yield* linkedTo(a)).toEqual(["Charlie"]);
        expect(yield* linkedTo(c)).toEqual(["Alpha"]);
        expect((yield* c.linkSessions).map((session) => session.client.label)).toEqual([
          "T3 Code · Alpha · personal",
        ]);

        // Bravo finds out when it next asks, and drops the links the cluster gave it.
        yield* settle(b);
        expect((yield* b.clusters.get(cluster)).self).toBeUndefined();
        expect(yield* linkedTo(b)).toEqual([]);
      }),
    ),
);

it.live("a member that leaves keeps the members it admitted; one that is distrusted does not", () =>
  run(
    Effect.gen(function* () {
      const [a, b, c, d] = yield* Effect.all([
        serve("a", "Alpha"),
        serve("b", "Bravo"),
        serve("c", "Charlie"),
        serve("d", "Delta"),
      ]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      const adminInvite = yield* serverInvite(a, cluster, { admit: true, uses: 2 });
      yield* b.clusters.join({ invite: adminInvite });
      yield* c.clusters.join({ invite: adminInvite });
      yield* settle(a, b, c);
      yield* d.clusters.join({ invite: yield* serverInvite(c, cluster) });
      yield* settle(a, b, c, d);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);

      // Charlie leaves by itself: Delta, which it admitted, stays.
      yield* c.clusters.leave(cluster);
      yield* settle(a, b, d);
      expect(yield* c.clusters.list).toEqual([]);
      expect(yield* linkedTo(c)).toEqual([]);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo", "Delta"]);

      // Bravo admits Echo, then Alpha distrusts Bravo: everyone Bravo let in goes with it.
      const e = yield* serve("e", "Echo");
      yield* e.clusters.join({ invite: yield* serverInvite(b, cluster) });
      yield* settle(a, b, d, e);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo", "Delta", "Echo"]);
      yield* a.clusters.remove({ cluster, member: "Bravo", distrust: true });
      yield* settle(a, d);
      expect(yield* membersOf(d, cluster)).toEqual(["Alpha", "Delta"]);
      expect(yield* linkedTo(a)).toEqual(["Delta"]);

      // Echo was never removed by name, and still learns that it is out.
      yield* settle(e);
      expect((yield* e.clusters.get(cluster)).self).toBeUndefined();
      expect(yield* linkedTo(e)).toEqual([]);
    }),
  ),
);

it.live("a member cannot remove one admitted closer to the creating key", () =>
  run(
    Effect.gen(function* () {
      const [a, b, c] = yield* Effect.all([
        serve("a", "Alpha"),
        serve("b", "Bravo"),
        serve("c", "Charlie"),
      ]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster, { admit: true }) });
      yield* settle(a, b);
      yield* c.clusters.join({ invite: yield* serverInvite(b, cluster, { admit: true }) });
      yield* settle(a, b, c);

      const refused = yield* c.clusters
        .remove({ cluster, member: "Bravo", distrust: false })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ reason: "not_allowed" });
      yield* settle(a, b, c);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha", "Bravo", "Charlie"]);
    }),
  ),
);

it.live("a client device joins once, finds every server, and loses its access when removed", () =>
  run(
    Effect.gen(function* () {
      const [a, b] = yield* Effect.all([serve("a", "Alpha"), serve("b", "Bravo")]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster) });
      yield* settle(a, b);

      const phone = yield* makeClientDevice("Phone");
      const invite = Option.getOrThrow(
        decodeClusterInvite(
          (yield* a.clusters.invite({
            cluster,
            kind: "client",
            serve: false,
            reach: true,
            admit: false,
            access: "full-access",
          })).token,
        ),
      );
      yield* phone.join(a, invite);

      // Bravo has not heard of the phone yet: the phone brings its own admission.
      const answer = yield* phone.exchange(b, cluster);
      const grant = Option.getOrThrow(
        readClusterExchangeGrant(answer.response, {
          signer: yield* b.clusters.memberKey,
          cluster,
          environmentId: b.descriptor.environmentId as EnvironmentId,
          jti: answer.jti,
        }),
      );
      if (grant.as !== "client") throw new Error("expected a client pairing");

      // Only the phone's own proof key redeems the pairing.
      const redeem = (proofKeyThumbprint: string) =>
        b.auth.exchangeBootstrapCredentialForAccessToken(
          grant.credential,
          undefined,
          { deviceType: "mobile" },
          { proofKeyThumbprint },
        );
      expect((yield* redeem("another-device").pipe(Effect.flip))._tag).toBe(
        "ServerAuthInvalidCredentialError",
      );
      const independent = yield* b.auth.createPairingLink({
        label: "Direct pairing",
        proofKeyThumbprint: phone.key,
      });
      yield* b.auth.exchangeBootstrapCredentialForAccessToken(
        independent.credential,
        undefined,
        { deviceType: "mobile" },
        { proofKeyThumbprint: phone.key },
      );
      const session = yield* redeem(phone.key);
      const signedIn = () =>
        b.auth
          .listSessions()
          .pipe(
            Effect.map((sessions) =>
              sessions.some((each) => each.client.label === "Phone · personal"),
            ),
          );
      expect(session.access_token).toBeTypeOf("string");
      expect(yield* signedIn()).toBe(true);

      // The phone learns of both servers from either one.
      yield* phone.sync(b, cluster);
      expect(yield* membersOf(b, cluster)).toEqual(["Alpha", "Bravo", "Phone"]);

      // A request counts once, and only at the environment it was signed for.
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
      const signed = (aud: string, jti: string) => ({
        request: signClusterRecordNow(phone.signer, {
          t: "sync",
          cluster,
          aud,
          iat,
          jti,
        }),
        have: [],
        records: [],
      });
      const once = signed(a.descriptor.environmentId, "once");
      yield* a.clusters.answerSync(once);
      expect(yield* a.clusters.answerSync(once).pipe(Effect.flip)).toMatchObject({
        reason: "invalid_request",
      });
      expect(
        yield* a.clusters.answerSync(signed(b.descriptor.environmentId, "other")).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalid_request" });

      yield* a.clusters.remove({ cluster, member: "Phone", distrust: false });
      yield* settle(a, b);
      expect(yield* signedIn()).toBe(false);
      expect((yield* b.auth.listSessions()).map((each) => each.client.label)).toContain(
        "Direct pairing",
      );
      expect(yield* phone.exchange(b, cluster).pipe(Effect.flip)).toMatchObject({
        reason: "not_a_member",
      });
    }),
  ),
);

it.live("clusters stay apart on a machine that is in two of them", () =>
  run(
    Effect.gen(function* () {
      const [ivan, alex, laptop] = yield* Effect.all([
        serve("ivan", "Ivan"),
        serve("alex", "Alex"),
        serve("laptop", "Laptop"),
      ]);
      const personal = (yield* ivan.clusters.create({ name: "personal" })).cluster;
      const family = (yield* alex.clusters.create({ name: "family" })).cluster;
      yield* laptop.clusters.join({ invite: yield* serverInvite(ivan, personal) });
      yield* laptop.clusters.join({ invite: yield* serverInvite(alex, family) });
      yield* settle(ivan, alex, laptop);

      expect(yield* linkedTo(laptop)).toEqual(["Alex", "Ivan"]);
      // Neither cluster learns of the other's members, and neither side is linked across.
      expect(yield* membersOf(ivan, personal)).toEqual(["Ivan", "Laptop"]);
      expect(yield* membersOf(alex, family)).toEqual(["Alex", "Laptop"]);
      expect(yield* linkedTo(ivan)).toEqual(["Laptop"]);
      expect(yield* linkedTo(alex)).toEqual(["Laptop"]);
      expect((yield* ivan.clusters.list).map((each) => each.name)).toEqual(["personal"]);

      // Leaving one cluster leaves the other's links alone.
      yield* laptop.clusters.leave(family);
      yield* settle(ivan, alex, laptop);
      expect(yield* linkedTo(laptop)).toEqual(["Ivan"]);
      expect(yield* linkedTo(alex)).toEqual([]);
    }),
  ),
);

it.live("a cluster shared with another lets that one's members in and reaches none of them", () =>
  run(
    Effect.gen(function* () {
      const [ivan, dad, den] = yield* Effect.all([
        serve("ivan", "Ivan"),
        serve("dad", "Dad"),
        serve("den", "Den"),
      ]);
      const mine = (yield* ivan.clusters.create({ name: "mine" })).cluster;
      const dads = (yield* dad.clusters.create({
        name: "dads",
        offer: "read-only",
        advertise: [dad.url],
      })).cluster;
      yield* den.clusters.join({ invite: yield* serverInvite(dad, dads) });
      yield* settle(dad, den);

      const invite = (yield* ivan.clusters.invite({
        cluster: mine,
        kind: "server",
        serve: true,
        reach: false,
        admit: false,
        access: "full-access",
        uses: null,
      })).token;
      const ordinary = yield* serverInvite(ivan, mine, { admit: true, uses: null });
      expect(
        yield* dad.clusters.share({ cluster: dads, invite: ordinary }).pipe(Effect.flip),
      ).toMatchObject({
        reason: "invalid_invite",
      });
      // Den may not admit, so it cannot share the cluster it is in.
      expect(yield* den.clusters.share({ cluster: dads, invite }).pipe(Effect.flip)).toMatchObject({
        reason: "not_allowed",
      });
      yield* dad.clusters.share({ cluster: dads, invite });
      yield* settle(dad, den, ivan);

      expect(yield* linkedTo(ivan)).toEqual(["Dad", "Den"]);
      expect(yield* dad.clusters.get(mine)).toMatchObject({
        offer: "read-only",
        advertise: [dad.url],
        sharedFrom: dads,
      });
      expect((yield* ivan.links.list).find((link) => link.label === "Dad")?.access).toBe(
        "read-only",
      );
      expect(yield* linkedTo(dad)).toEqual(["Den"]);
      expect(yield* linkedTo(den)).toEqual(["Dad"]);
      expect(yield* ivan.linkSessions).toEqual([]);
      expect((yield* den.clusters.get(mine)).self).toMatchObject({
        serve: true,
        reach: false,
        admit: false,
      });

      const third = yield* serve("third", "Third");
      const other = (yield* third.clusters.create({ name: "other" })).cluster;
      const toThird = yield* third.clusters.invite({
        cluster: other,
        kind: "server",
        serve: true,
        reach: false,
        admit: false,
        access: "full-access",
        uses: null,
      });
      yield* ivan.clusters.share({ cluster: mine, invite: toThird.token });
      yield* settle(ivan, dad, den, third);
      expect(yield* linkedTo(third)).toEqual(["Ivan"]);
      expect(yield* membersOf(third, other)).toEqual(["Ivan", "Third"]);
      yield* ivan.clusters.unshare({ cluster: mine, with: other });
      yield* settle(ivan, third);

      // A machine that joins the shared cluster later is let in the same way.
      const shed = yield* serve("shed", "Shed");
      yield* shed.clusters.join({ invite: yield* serverInvite(dad, dads, { uses: 1 }) });
      yield* settle(dad, den, shed, ivan);
      expect(yield* linkedTo(ivan)).toEqual(["Dad", "Den", "Shed"]);
      expect(yield* linkedTo(shed)).toEqual(["Dad", "Den"]);

      // One machine can be put out without ending the share, and does not walk back in.
      yield* ivan.clusters.remove({ cluster: mine, member: "Shed", distrust: false });
      yield* settle(ivan, shed, dad);
      expect(yield* linkedTo(ivan)).toEqual(["Dad", "Den"]);

      expect(yield* dad.clusters.unshare({ cluster: dads, with: "mine" })).toBe(true);
      yield* settle(dad, den, shed, ivan);
      expect(yield* linkedTo(ivan)).toEqual([]);
      expect((yield* den.clusters.list).map((each) => each.name)).toEqual(["dads"]);
      expect(yield* membersOf(ivan, mine)).toEqual(["Ivan"]);
      expect(yield* linkedTo(den)).toEqual(["Dad", "Shed"]);
    }),
  ),
);

it.live("a link made by hand is not the cluster's to replace or remove", () =>
  run(
    Effect.gen(function* () {
      const [a, b] = yield* Effect.all([serve("a", "Alpha"), serve("b", "Bravo")]);
      const pairing = yield* b.auth.issuePairingCredential({
        access: "read-only",
        purpose: "peer-link",
      });
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "read-only" });

      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster) });
      yield* settle(a, b);
      expect((yield* a.links.list).map((link) => link.access)).toEqual(["read-only"]);

      yield* a.clusters.leave(cluster);
      expect(yield* linkedTo(a)).toEqual(["Bravo"]);
    }),
  ),
);

it.live("members report how they reach each other; one from before reports has none", () =>
  run(
    Effect.gen(function* () {
      const [a, b, c] = yield* Effect.all([
        serve("a", "Alpha"),
        serve("b", "Bravo"),
        serve("c", "Charlie"),
      ]);
      const pairing = yield* c.auth.issuePairingCredential({
        access: "read-only",
        purpose: "peer-link",
      });
      yield* a.links.link({ url: c.url, pairingCode: pairing.credential, access: "read-only" });
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      yield* b.clusters.join({ invite: yield* serverInvite(a, cluster) });
      yield* settle(a, b);

      const clientInvite = () =>
        a.clusters
          .invite({
            cluster,
            kind: "client",
            serve: false,
            reach: true,
            admit: false,
            access: "full-access",
          })
          .pipe(Effect.map((invite) => Option.getOrThrow(decodeClusterInvite(invite.token))));
      const [phone, older] = yield* Effect.all([
        makeClientDevice("Phone"),
        makeClientDevice("Older phone"),
      ]);
      yield* phone.join(a, yield* clientInvite());
      yield* older.join(a, yield* clientInvite());
      const at = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
      yield* phone.sync(a, cluster, {
        at,
        reaches: [{ environmentId: a.descriptor.environmentId as EnvironmentId, via: "cluster" }],
      });
      yield* older.sync(a, cluster);

      const [aKey, bKey] = yield* Effect.all([a.clusters.memberKey, b.clusters.memberKey]);
      const reports = yield* a.clusters.reports(cluster);
      const byMember = new Map(reports.map((report) => [report.member, report]));
      expect(reports[0]?.member).toBe(aKey);
      expect(byMember.get(aKey)?.reaches).toMatchObject([
        { environmentId: b.descriptor.environmentId, via: "cluster" },
        { environmentId: c.descriptor.environmentId, via: "manual", label: "Charlie" },
      ]);
      expect(byMember.get(bKey)?.reaches).toMatchObject([
        { environmentId: a.descriptor.environmentId, via: "cluster" },
      ]);
      expect(byMember.get(phone.key)?.reaches).toEqual([
        { environmentId: a.descriptor.environmentId, via: "cluster" },
      ]);
      expect(byMember.has(older.key)).toBe(false);

      // A report is only what a member says: the hand-made link stays as it was made.
      expect((yield* a.links.list).find((link) => link.label === "Charlie")?.access).toBe(
        "read-only",
      );
    }),
  ),
);

it.live("a clusters file joins what it names and leaves what it stops naming", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const [a, b] = yield* Effect.all([serve("a", "Alpha"), serve("b", "Bravo")]);
      const { cluster } = yield* a.clusters.create({ name: "personal" });
      const secret = `${b.file.path}.invite`;
      yield* fs.writeFileString(
        b.file.path,
        JSON.stringify({
          clusters: [{ inviteFile: secret, provideOnly: true, offer: "read-only" }],
        }),
      );

      // The invitation is not there yet, as before a secrets service has run: nothing changes.
      yield* b.file.apply;
      expect(yield* b.clusters.list).toEqual([]);

      yield* fs.writeFileString(secret, `${yield* serverInvite(a, cluster, { uses: null })}\n`);
      yield* b.file.apply;
      yield* settle(a, b);
      expect((yield* b.clusters.get(cluster)).self).toMatchObject({ serve: true, reach: false });
      expect((yield* b.clusters.get(cluster)).managed).toBe(true);
      expect((yield* a.links.list).map((link) => link.access)).toEqual(["read-only"]);

      // Removed by the cluster, it does not walk back in with the invitation it still holds.
      yield* a.clusters.remove({ cluster, member: "Bravo", distrust: false });
      yield* settle(a, b);
      yield* b.file.apply;
      yield* settle(a, b);
      expect(yield* membersOf(a, cluster)).toEqual(["Alpha"]);

      yield* fs.writeFileString(b.file.path, JSON.stringify({ clusters: [] }));
      yield* b.file.apply;
      expect(yield* b.clusters.list).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
