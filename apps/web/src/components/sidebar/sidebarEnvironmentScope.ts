import type { EnvironmentGroups, EnvironmentId } from "@t3tools/contracts";

export const ALL_ENVIRONMENTS_SCOPE_VALUE = "all";
const GROUP_SCOPE_VALUE_PREFIX = "group:";

export interface SidebarEnvironmentIdentity {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export type SidebarEnvironmentScopeItem =
  | {
      readonly kind: "all";
      readonly value: typeof ALL_ENVIRONMENTS_SCOPE_VALUE;
      readonly label: string;
    }
  | {
      readonly kind: "group";
      readonly value: string;
      readonly groupId: string;
      readonly label: string;
      readonly visible: boolean;
      readonly defaultVisible: boolean;
      readonly memberIds: readonly EnvironmentId[];
      readonly savedMemberIds: readonly EnvironmentId[];
    }
  | {
      readonly kind: "environment";
      readonly value: EnvironmentId;
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly groupLabel: string | null;
    };

export function environmentGroupScopeValue(groupId: string): string {
  return `${GROUP_SCOPE_VALUE_PREFIX}${groupId}`;
}

export function resolveSidebarEnvironmentScopeIds(input: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly persistedIds: ReadonlyArray<string>;
  readonly canClearMissingScope: boolean;
}): EnvironmentId[] {
  if (input.persistedIds.length === 0) return [];
  if (!input.canClearMissingScope) {
    return [...new Set(input.persistedIds)] as EnvironmentId[];
  }
  const available = new Set<string>(input.environmentIds);
  return [...new Set(input.persistedIds.filter((id) => available.has(id)))] as EnvironmentId[];
}

export function toggleSidebarEnvironmentScopeId(
  currentIds: ReadonlyArray<EnvironmentId>,
  targetId: EnvironmentId,
): EnvironmentId[] {
  return currentIds.includes(targetId)
    ? currentIds.filter((candidate) => candidate !== targetId)
    : [...currentIds, targetId];
}

export function toggleSidebarEnvironmentGroupScopeIds(
  currentIds: ReadonlyArray<EnvironmentId>,
  memberIds: ReadonlyArray<EnvironmentId>,
): EnvironmentId[] {
  if (memberIds.length === 0) return [...currentIds];
  const memberSet = new Set(memberIds);
  const allSelected = memberIds.every((id) => currentIds.includes(id));
  if (allSelected) {
    return currentIds.filter((id) => !memberSet.has(id));
  }
  return [...new Set([...currentIds, ...memberIds])];
}

export function isSidebarEnvironmentGroupSelected(
  currentIds: ReadonlyArray<EnvironmentId>,
  memberIds: ReadonlyArray<EnvironmentId>,
): boolean {
  return (
    memberIds.length > 0 &&
    currentIds.length > 0 &&
    memberIds.every((id) => currentIds.includes(id))
  );
}

export function buildSidebarEnvironmentScopeItems(input: {
  readonly allLabel: string;
  readonly environments: ReadonlyArray<SidebarEnvironmentIdentity>;
  readonly groups: EnvironmentGroups;
  readonly groupOverrides: ReadonlyMap<string, boolean>;
  readonly knownEnvironmentIds: ReadonlySet<EnvironmentId>;
}): SidebarEnvironmentScopeItem[] {
  const groupLabelByEnvironmentId = new Map<EnvironmentId, string>();
  const groupItems: SidebarEnvironmentScopeItem[] = Object.entries(input.groups).map(
    ([groupId, group]) => {
      for (const environmentId of group.environmentIds) {
        groupLabelByEnvironmentId.set(environmentId, group.label);
      }
      const visible = input.groupOverrides.get(groupId) ?? group.defaultVisible;
      const savedMemberIds = group.environmentIds.filter((id) => input.knownEnvironmentIds.has(id));
      return {
        kind: "group",
        value: environmentGroupScopeValue(groupId),
        groupId,
        label: group.label,
        visible,
        defaultVisible: group.defaultVisible,
        memberIds: group.environmentIds,
        savedMemberIds,
      };
    },
  );

  const environmentItems: SidebarEnvironmentScopeItem[] = input.environments.map((environment) => ({
    kind: "environment",
    value: environment.environmentId,
    environmentId: environment.environmentId,
    label: environment.label,
    groupLabel: groupLabelByEnvironmentId.get(environment.environmentId) ?? null,
  }));

  return [
    { kind: "all", value: ALL_ENVIRONMENTS_SCOPE_VALUE, label: input.allLabel },
    ...groupItems,
    ...environmentItems,
  ];
}

export function filterSidebarEnvironmentScopeItems<
  TItem extends { readonly value: string },
>(input: {
  readonly items: readonly TItem[];
  readonly query: string;
  readonly matches: (item: TItem, query: string) => boolean;
}): readonly TItem[] {
  const query = input.query.trim();
  if (query.length === 0) return input.items;
  return input.items.filter(
    (item) => item.value !== ALL_ENVIRONMENTS_SCOPE_VALUE && input.matches(item, query),
  );
}

interface SidebarEnvironmentScopeMenuState {
  readonly open: boolean;
  readonly query: string;
}

type SidebarEnvironmentScopeMenuAction =
  | { readonly type: "query-changed"; readonly query: string }
  | { readonly type: "open-changed"; readonly open: boolean };

export function reduceSidebarEnvironmentScopeMenuState(
  state: SidebarEnvironmentScopeMenuState,
  action: SidebarEnvironmentScopeMenuAction,
): SidebarEnvironmentScopeMenuState {
  switch (action.type) {
    case "query-changed":
      return { ...state, query: action.query };
    case "open-changed":
      return { open: action.open, query: "" };
  }
}
