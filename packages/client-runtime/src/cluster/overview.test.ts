import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ClusterId,
  type ClusterInfo,
  ClusterMemberKey,
  type ClusterMemberInfo,
} from "@t3tools/contracts/cluster";
import * as DateTime from "effect/DateTime";

import type { ClusterSummary } from "./deviceClusters.ts";
import { clusterOutsiders, clusterOverviews, clusterReachGrid } from "./overview.ts";

const cluster = ClusterId.make("cluster-personal");
const env = (id: string) => EnvironmentId.make(`environment-${id}`);
const key = (id: string) => ClusterMemberKey.make(`key-${id}`);

const server = (id: string, label: string, self = false): ClusterMemberInfo => ({
  key: key(id),
  kind: "server",
  environmentId: env(id),
  label,
  serve: true,
  reach: true,
  admit: false,
  access: "full-access",
  urls: [],
  self,
});
const phone: ClusterMemberInfo = {
  key: key("phone"),
  kind: "client",
  label: "Phone",
  serve: false,
  reach: true,
  admit: false,
  access: "full-access",
  urls: [],
  self: false,
};

const info = (self: string, reports: ClusterInfo["reports"]): ClusterInfo => ({
  cluster,
  name: "personal",
  standing: "member",
  canAdmit: true,
  holdsCreatingKey: false,
  offer: "full-access",
  managed: false,
  sharedWith: [],
  members: [
    server("a", "Alpha", self === "a"),
    server("b", "Bravo", self === "b"),
    // Charlie runs a version from before reports.
    server("c", "Charlie", self === "c"),
    phone,
  ],
  joinedAt: DateTime.makeUnsafe(0),
  ...(reports === undefined ? {} : { reports }),
});

const device: ClusterSummary = {
  cluster,
  name: "personal",
  standing: "member",
  members: [
    {
      key: key("phone"),
      kind: "client",
      label: "Phone",
      serve: false,
      reach: true,
      admit: false,
      self: true,
      environmentId: undefined,
      connection: undefined,
      problem: undefined,
    },
  ],
  lastSyncedAt: undefined,
  joinedAt: 0,
  problem: undefined,
  report: {
    at: 500,
    reaches: [
      { environmentId: env("a"), via: "cluster" },
      { environmentId: env("laptop"), label: "Laptop", via: "manual" },
    ],
  },
};

describe("clusterOverviews", () => {
  it("draws every member's reach from the newest report, unknown where none was sent", () => {
    const [overview] = clusterOverviews(
      [device],
      [
        {
          environmentId: env("a"),
          label: "Alpha",
          clusters: [
            info("a", [
              {
                member: key("a"),
                heardAt: 100,
                at: 100,
                reaches: [
                  { environmentId: env("b"), via: "fleet" },
                  { environmentId: env("c"), via: "cluster", failing: true },
                  { environmentId: env("mini"), label: "Mini", via: "fleet" },
                ],
              },
              // An older word from Bravo than the one Bravo itself gives.
              { member: key("b"), heardAt: 50, at: 50, reaches: [] },
            ]),
          ],
        },
        {
          environmentId: env("b"),
          label: "Bravo",
          clusters: [
            info("b", [
              {
                member: key("b"),
                heardAt: 120,
                at: 120,
                reaches: [{ environmentId: env("a"), via: "cluster" }],
              },
              // Phone's report as Bravo heard it is older than the one the phone holds now.
              { member: key("phone"), heardAt: 90, at: 90, reaches: [] },
            ]),
          ],
        },
      ],
    );
    if (overview === undefined) throw new Error("expected the cluster");
    expect(overview.members.map((member) => [member.label, member.isDevice])).toEqual([
      ["Alpha", false],
      ["Bravo", false],
      ["Charlie", false],
      ["Phone", true],
    ]);
    expect(overview.members.find((member) => member.label === "Alpha")?.host?.environmentId).toBe(
      env("a"),
    );

    const grid = clusterReachGrid(overview);
    expect(grid.columns.map((column) => column.label)).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(
      Object.fromEntries(
        grid.rows.map((row, index) => [row.label, grid.cells[index]!.map((cell) => cell.kind)]),
      ),
    ).toEqual({
      Alpha: ["self", "fleet", "waiting"],
      Bravo: ["cluster", "self", "waiting"],
      Charlie: ["unknown", "unknown", "self"],
      Phone: ["cluster", "waiting", "waiting"],
    });

    expect(
      clusterOutsiders(overview).map((outsider) => [
        outsider.label,
        outsider.seenBy.map(({ member, reach }) => [member.label, reach.via]),
      ]),
    ).toEqual([
      ["Laptop", [["Phone", "manual"]]],
      ["Mini", [["Alpha", "fleet"]]],
    ]);
  });
});
