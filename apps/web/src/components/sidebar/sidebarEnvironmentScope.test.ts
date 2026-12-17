import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_ENVIRONMENTS_SCOPE_VALUE,
  buildSidebarEnvironmentScopeItems,
  environmentGroupScopeValue,
  filterSidebarEnvironmentScopeItems,
  isSidebarEnvironmentGroupSelected,
  reduceSidebarEnvironmentScopeMenuState,
  resolveSidebarEnvironmentScopeIds,
  toggleSidebarEnvironmentGroupScopeIds,
  toggleSidebarEnvironmentScopeId,
} from "./sidebarEnvironmentScope";

const LOCAL = EnvironmentId.make("env-local");
const WORK = EnvironmentId.make("env-work");
const FAMILY = EnvironmentId.make("env-family");
const MISSING = EnvironmentId.make("env-missing");

describe("resolveSidebarEnvironmentScopeIds", () => {
  it("preserves persisted IDs before catalog readiness and filters unavailable ones once ready", () => {
    expect(
      resolveSidebarEnvironmentScopeIds({
        environmentIds: [],
        persistedIds: [WORK, WORK, FAMILY],
        canClearMissingScope: false,
      }),
    ).toEqual([WORK, FAMILY]);

    expect(
      resolveSidebarEnvironmentScopeIds({
        environmentIds: [LOCAL, WORK],
        persistedIds: [WORK, FAMILY],
        canClearMissingScope: true,
      }),
    ).toEqual([WORK]);

    expect(
      resolveSidebarEnvironmentScopeIds({
        environmentIds: [LOCAL],
        persistedIds: [FAMILY],
        canClearMissingScope: true,
      }),
    ).toEqual([]);
  });
});

describe("toggleSidebarEnvironmentScopeId and group toggles", () => {
  it("toggles single environments and whole groups", () => {
    expect(toggleSidebarEnvironmentScopeId([], LOCAL)).toEqual([LOCAL]);
    expect(toggleSidebarEnvironmentScopeId([LOCAL, WORK], LOCAL)).toEqual([WORK]);

    expect(toggleSidebarEnvironmentGroupScopeIds([LOCAL], [WORK, FAMILY])).toEqual([
      LOCAL,
      WORK,
      FAMILY,
    ]);
    expect(toggleSidebarEnvironmentGroupScopeIds([LOCAL, WORK, FAMILY], [WORK, FAMILY])).toEqual([
      LOCAL,
    ]);
    expect(isSidebarEnvironmentGroupSelected([LOCAL, WORK], [WORK])).toBe(true);
    expect(isSidebarEnvironmentGroupSelected([LOCAL], [LOCAL, WORK])).toBe(false);
    expect(isSidebarEnvironmentGroupSelected([], [LOCAL])).toBe(false);
  });
});

describe("buildSidebarEnvironmentScopeItems and menu filtering", () => {
  it("lists all, declared groups with effective visibility and saved members, and visible environments", () => {
    const items = buildSidebarEnvironmentScopeItems({
      allLabel: "All environments",
      environments: [
        { environmentId: LOCAL, label: "Ryzen" },
        { environmentId: WORK, label: "MacBook" },
      ],
      groups: {
        personal: {
          label: "My machines",
          environmentIds: [LOCAL, WORK],
          defaultVisible: true,
        },
        family: {
          label: "Family",
          environmentIds: [FAMILY, MISSING],
          defaultVisible: false,
        },
      },
      groupOverrides: new Map([["personal", true]]),
      knownEnvironmentIds: new Set([LOCAL, WORK, FAMILY]),
    });

    expect(items).toEqual([
      { kind: "all", value: ALL_ENVIRONMENTS_SCOPE_VALUE, label: "All environments" },
      {
        kind: "group",
        value: environmentGroupScopeValue("personal"),
        groupId: "personal",
        label: "My machines",
        visible: true,
        defaultVisible: true,
        memberIds: [LOCAL, WORK],
        savedMemberIds: [LOCAL, WORK],
      },
      {
        kind: "group",
        value: environmentGroupScopeValue("family"),
        groupId: "family",
        label: "Family",
        visible: false,
        defaultVisible: false,
        memberIds: [FAMILY, MISSING],
        savedMemberIds: [FAMILY],
      },
      {
        kind: "environment",
        value: LOCAL,
        environmentId: LOCAL,
        label: "Ryzen",
        groupLabel: "My machines",
      },
      {
        kind: "environment",
        value: WORK,
        environmentId: WORK,
        label: "MacBook",
        groupLabel: "My machines",
      },
    ]);

    expect(
      filterSidebarEnvironmentScopeItems({
        items,
        query: "fam",
        matches: (item, query) => item.label.toLowerCase().includes(query.toLowerCase()),
      }).map((item) => item.value),
    ).toEqual([environmentGroupScopeValue("family")]);

    expect(
      reduceSidebarEnvironmentScopeMenuState(
        { open: true, query: "ryz" },
        { type: "open-changed", open: false },
      ),
    ).toEqual({ open: false, query: "" });
  });
});
