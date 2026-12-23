import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ClusterAdmission,
  ClusterRecordId,
  ClusterSignedRecord,
} from "@t3tools/contracts/cluster";
import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  clusterChainOf,
  clusterIdOf,
  clusterMemberKeyOf,
  clusterRecordIdOf,
  clusterRecordsSignedVia,
  type SoftwareClusterSigner,
  decodeClusterInvite,
  encodeClusterInvite,
  evaluateCluster,
  generateClusterPrivateKey,
  readClusterExchangeGrant,
  readClusterRecord,
  readClusterRequest,
  signClusterRecordNow,
  softwareClusterSigner,
} from "./cluster.ts";

const newSigner = () => softwareClusterSigner(generateClusterPrivateKey());
type ClusterSigner = SoftwareClusterSigner;
const sign = signClusterRecordNow;

/** A cluster under construction: signs records and reads back who is in it. */
const makeCluster = () => {
  const root = newSigner();
  const cluster = clusterIdOf(root.publicJwk);
  const records: Array<ClusterSignedRecord> = [];
  const add = (signer: ClusterSigner, payload: unknown) => {
    const record = sign(signer, payload);
    records.push(record);
    return clusterRecordIdOf(record);
  };
  const admit = (
    signer: ClusterSigner,
    via: ClusterRecordId | undefined,
    subject: ClusterSigner,
    role: Partial<Pick<ClusterAdmission, "serve" | "reach" | "admit" | "kind">> = {},
  ) =>
    add(signer, {
      t: "admit",
      cluster,
      ...(via === undefined ? {} : { via }),
      subject: clusterMemberKeyOf(subject.publicJwk),
      kind: role.kind ?? "server",
      ...(role.kind === "client"
        ? {}
        : { environmentId: `env-${clusterMemberKeyOf(subject.publicJwk).slice(0, 6)}` }),
      label: "machine",
      serve: role.serve ?? true,
      reach: role.reach ?? true,
      admit: role.admit ?? false,
      access: "full-access",
      at: 1,
    });
  const revoke = (
    signer: ClusterSigner,
    via: ClusterRecordId | undefined,
    target: ClusterRecordId,
    keep: ReadonlyArray<ClusterRecordId> = [],
  ) =>
    add(signer, {
      t: "revoke",
      cluster,
      ...(via === undefined ? {} : { via }),
      target,
      keep,
      at: 2,
    });
  const verified = () => records.flatMap((record) => Option.toArray(readClusterRecord(record)));
  const view = () => evaluateCluster(cluster, verified());
  const has = (signer: ClusterSigner) =>
    view().members.some((member) => member.key === clusterMemberKeyOf(signer.publicJwk));
  return { root, cluster, records, add, admit, revoke, verified, view, has };
};

describe("cluster records", () => {
  it("reads back what was signed and rejects a changed record", () => {
    const signer = newSigner();
    const cluster = clusterIdOf(signer.publicJwk);
    const record = sign(signer, { t: "genesis", cluster, name: "personal", at: 5 });
    const read = Option.getOrThrow(readClusterRecord(record));
    assert.strictEqual(read.signer, clusterMemberKeyOf(signer.publicJwk));
    assert.deepStrictEqual(read.payload, { t: "genesis", cluster, name: "personal", at: 5 });

    const [header, , signature] = record.split(".");
    const forged = sign(newSigner(), { t: "genesis", cluster, name: "theirs", at: 5 });
    assert.isTrue(
      Option.isNone(readClusterRecord(`${header}.${forged.split(".")[1]}.${signature}`)),
    );
  });

  it("round-trips an invitation and rejects other text", () => {
    const invite = {
      cluster: makeCluster().cluster,
      name: "personal",
      inviter: EnvironmentId.make("env-a"),
      urls: ["https://a.example.ts.net/"] as const,
      secret: "s3cret",
    };
    assert.deepStrictEqual(
      Option.getOrThrow(decodeClusterInvite(` ${encodeClusterInvite(invite)}\n`)),
      invite,
    );
    assert.isTrue(Option.isNone(decodeClusterInvite("not an invitation")));
  });
});

describe("cluster requests", () => {
  const signer = newSigner();
  const cluster = clusterIdOf(newSigner().publicJwk);
  const request = (iat: number, aud = "env-a") =>
    sign(signer, { t: "sync", cluster, aud, iat, jti: "one" });
  const expected = { audience: EnvironmentId.make("env-a"), nowEpochSeconds: 1_000 };

  it("accepts a recent request addressed here", () => {
    assert.isTrue(Option.isSome(readClusterRequest(request(900), expected)));
  });

  it("refuses one for another environment or outside the time window", () => {
    assert.isTrue(Option.isNone(readClusterRequest(request(1_000, "env-b"), expected)));
    assert.isTrue(Option.isNone(readClusterRequest(request(100), expected)));
  });

  it("accepts an answer only from the member asked, for the request sent", () => {
    const environmentId = EnvironmentId.make("env-a");
    const answer = sign(signer, {
      t: "exchanged",
      cluster,
      re: "one",
      environmentId,
      grant: { as: "link", token: "tok", access: "full-access", expiresAt: 9 },
    });
    const from = { signer: clusterMemberKeyOf(signer.publicJwk), cluster, environmentId };
    assert.isTrue(Option.isSome(readClusterExchangeGrant(answer, { ...from, jti: "one" })));
    assert.isTrue(Option.isNone(readClusterExchangeGrant(answer, { ...from, jti: "two" })));
    assert.isTrue(
      Option.isNone(
        readClusterExchangeGrant(answer, {
          ...from,
          signer: clusterMemberKeyOf(newSigner().publicJwk),
          jti: "one",
        }),
      ),
    );
  });
});

describe("evaluateCluster", () => {
  it("admits through a chain of members that may admit", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    const admissionB = c.admit(a, admissionA, b);
    assert.isTrue(c.has(a) && c.has(b));
    assert.deepStrictEqual(clusterChainOf(c.view(), admissionB).map(clusterRecordIdOf), [
      admissionA,
      admissionB,
    ]);
  });

  it("gives the same answer whatever order the records arrive in", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    c.admit(a, c.admit(c.root, undefined, a, { admit: true }), b);
    const forwards = evaluateCluster(c.cluster, c.verified());
    const backwards = evaluateCluster(c.cluster, c.verified().toReversed());
    assert.deepStrictEqual(backwards.members, forwards.members);
  });

  it("ignores an admission from a member that may not admit, or from a stranger", () => {
    const c = makeCluster();
    const [a, b, stranger] = [newSigner(), newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: false });
    c.admit(a, admissionA, b);
    c.admit(stranger, undefined, stranger, { admit: true });
    c.admit(stranger, admissionA, stranger);
    assert.isTrue(c.has(a));
    assert.isFalse(c.has(b) || c.has(stranger));
  });

  it("ignores records of another cluster", () => {
    const [c, other] = [makeCluster(), makeCluster()];
    const a = newSigner();
    other.admit(other.root, undefined, a);
    assert.isEmpty(evaluateCluster(c.cluster, other.verified()).members);
  });

  it("a removal that keeps nothing cuts off everyone the member admitted", () => {
    const c = makeCluster();
    const [a, b, d] = [newSigner(), newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    const admissionB = c.admit(a, admissionA, b, { admit: true });
    c.admit(b, admissionB, d);
    c.revoke(c.root, undefined, admissionA);
    assert.isFalse(c.has(a) || c.has(b) || c.has(d));
  });

  it("a member that leaves keeps the members it admitted but can admit no more", () => {
    const c = makeCluster();
    const [a, b, late] = [newSigner(), newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    c.admit(a, admissionA, b);
    c.revoke(a, admissionA, admissionA, clusterRecordsSignedVia(c.verified(), admissionA));
    c.admit(a, admissionA, late);
    assert.isFalse(c.has(a));
    assert.isTrue(c.has(b));
    assert.isFalse(c.has(late));
  });

  it("a member cannot remove one closer to the creating key", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    const admissionB = c.admit(a, admissionA, b, { admit: true });
    c.revoke(b, admissionB, admissionA);
    assert.isTrue(c.has(a) && c.has(b));
  });

  it("two members at the same distance that remove each other both go", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    const admissionB = c.admit(c.root, undefined, b, { admit: true });
    c.revoke(a, admissionA, admissionB);
    c.revoke(b, admissionB, admissionA);
    assert.isFalse(c.has(a) || c.has(b));
  });

  it("a removal by a member that was itself removed first does not count", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a, { admit: true });
    const admissionB = c.admit(c.root, undefined, b, { admit: true });
    c.revoke(c.root, undefined, admissionA);
    c.revoke(a, admissionA, admissionB);
    assert.isFalse(c.has(a));
    assert.isTrue(c.has(b));
  });

  it("a removed member can be admitted again under the same key", () => {
    const c = makeCluster();
    const a = newSigner();
    c.revoke(c.root, undefined, c.admit(c.root, undefined, a));
    assert.isFalse(c.has(a));
    // A second admission differs from the first, so the old removal does not reach it.
    c.add(c.root, {
      t: "admit",
      cluster: c.cluster,
      subject: clusterMemberKeyOf(a.publicJwk),
      kind: "client",
      label: "phone again",
      serve: false,
      reach: true,
      admit: false,
      access: "full-access",
      at: 3,
    });
    assert.isTrue(c.has(a));
  });

  it("a client never serves, and a server without an environment is not admitted", () => {
    const c = makeCluster();
    const [phone, nameless] = [newSigner(), newSigner()];
    c.admit(c.root, undefined, phone, { kind: "client", serve: true });
    c.add(c.root, {
      t: "admit",
      cluster: c.cluster,
      subject: clusterMemberKeyOf(nameless.publicJwk),
      kind: "server",
      label: "nameless",
      serve: true,
      reach: true,
      admit: false,
      access: "full-access",
      at: 1,
    });
    const [member] = c.view().members;
    assert.strictEqual(c.view().members.length, 1);
    assert.isFalse(member!.serve);
  });

  it("takes a serving member's latest route and ignores one signed for someone else", () => {
    const c = makeCluster();
    const [a, b] = [newSigner(), newSigner()];
    const admissionA = c.admit(c.root, undefined, a);
    const admissionB = c.admit(c.root, undefined, b, { serve: false });
    const route = (signer: ClusterSigner, via: ClusterRecordId, seq: number, url: string) =>
      c.add(signer, { t: "route", cluster: c.cluster, via, urls: [url], label: "a", seq });
    route(a, admissionA, 2, "https://new.example/");
    route(a, admissionA, 1, "https://old.example/");
    route(b, admissionA, 9, "https://hijack.example/");
    route(b, admissionB, 1, "https://not-serving.example/");
    const members = new Map(c.view().members.map((member) => [member.key, member]));
    assert.deepStrictEqual(members.get(clusterMemberKeyOf(a.publicJwk))!.urls, [
      "https://new.example/",
    ]);
    assert.isEmpty(members.get(clusterMemberKeyOf(b.publicJwk))!.urls);
  });

  it("shares the cluster on an admitting member's word, until one ends the share", () => {
    const c = makeCluster();
    const [admin, plain] = [newSigner(), newSigner()];
    const other = makeCluster().cluster;
    const admissionAdmin = c.admit(c.root, undefined, admin, { admit: true });
    const admissionPlain = c.admit(c.root, undefined, plain);
    const share = (signer: ClusterSigner, via: ClusterRecordId, to = other) =>
      c.add(signer, {
        t: "share",
        cluster: c.cluster,
        via,
        to,
        name: "theirs",
        invite: "x",
        at: 1,
      });
    share(plain, admissionPlain);
    share(admin, admissionAdmin, c.cluster);
    assert.isEmpty(c.view().shares);

    const shared = share(admin, admissionAdmin);
    assert.deepStrictEqual(
      c.view().shares.map((each) => each.to),
      [other],
    );
    // A member that leaves keeps what it signed, a share included.
    c.revoke(
      admin,
      admissionAdmin,
      admissionAdmin,
      clusterRecordsSignedVia(c.verified(), admissionAdmin),
    );
    assert.strictEqual(c.view().shares.length, 1);

    c.revoke(plain, admissionPlain, shared);
    assert.strictEqual(c.view().shares.length, 1);
    c.revoke(c.root, undefined, shared);
    assert.isEmpty(c.view().shares);
  });

  it("drops a share signed by a member that is distrusted", () => {
    const c = makeCluster();
    const admin = newSigner();
    const admission = c.admit(c.root, undefined, admin, { admit: true });
    c.add(admin, {
      t: "share",
      cluster: c.cluster,
      via: admission,
      to: makeCluster().cluster,
      name: "theirs",
      invite: "x",
      at: 1,
    });
    assert.strictEqual(c.view().shares.length, 1);
    c.revoke(c.root, undefined, admission);
    assert.isEmpty(c.view().shares);
  });

  it("names the cluster from the creating key only", () => {
    const c = makeCluster();
    c.add(c.root, { t: "genesis", cluster: c.cluster, name: "personal", at: 1 });
    c.add(newSigner(), { t: "genesis", cluster: c.cluster, name: "hijacked", at: 9 });
    assert.strictEqual(c.view().name, "personal");
  });
});
