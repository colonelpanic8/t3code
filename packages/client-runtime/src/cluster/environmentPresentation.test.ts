import { describe, expect, it } from "@effect/vitest";
import { ClusterId } from "@t3tools/contracts";

import { clusterInviteRequest } from "./environmentPresentation.ts";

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
