import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ClusterId } from "@t3tools/contracts/cluster";
import { encodeClusterInvite } from "@t3tools/shared/cluster";

import { clusterInviteFromQr, clusterInviteRequest } from "./environmentPresentation.ts";

describe("clusterInviteRequest", () => {
  const cluster = ClusterId.make("cluster-personal");
  // What the form still holds after the user picked machine options and then changed who it is for.
  const form = {
    cluster,
    role: "provideOnly",
    admit: true,
    reusable: true,
    ttlSeconds: 3600,
  } as const;

  it("sends a machine's role and standing only for a machine", () => {
    expect(clusterInviteRequest({ ...form, target: "server" })).toEqual({
      cluster,
      for: "server",
      role: "provideOnly",
      admit: false,
      reusable: true,
      ttlSeconds: 3600,
    });
    expect(clusterInviteRequest({ ...form, target: "client" })).toEqual({
      cluster,
      for: "client",
      reusable: true,
      ttlSeconds: 3600,
    });
    expect(clusterInviteRequest({ ...form, target: "cluster" })).toEqual({
      cluster,
      for: "cluster",
      ttlSeconds: 3600,
    });
  });
});

describe("clusterInviteFromQr", () => {
  it("takes an invitation from a scan and nothing else", () => {
    const invite = encodeClusterInvite({
      cluster: ClusterId.make("cluster-personal"),
      name: "personal",
      inviter: EnvironmentId.make("ryzen-shine"),
      urls: ["https://ryzen-shine.example.ts.net"],
      secret: "s".repeat(43),
    });
    expect(clusterInviteFromQr(` ${invite}\n`)).toBe(invite);
    expect(clusterInviteFromQr("t3cluster1.not-an-invitation")).toBeUndefined();
    expect(
      clusterInviteFromQr("https://ryzen-shine.example.ts.net/pair#token=abc"),
    ).toBeUndefined();
  });
});
