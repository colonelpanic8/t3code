import type { EnvironmentGroups, EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, EyeIcon, EyeOffIcon, LayersIcon, ServerIcon } from "lucide-react";
import { useReducer, useRef, type ReactNode } from "react";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "../ui/combobox";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import {
  ALL_ENVIRONMENTS_SCOPE_VALUE,
  buildSidebarEnvironmentScopeItems,
  filterSidebarEnvironmentScopeItems,
  isSidebarEnvironmentGroupSelected,
  reduceSidebarEnvironmentScopeMenuState,
  toggleSidebarEnvironmentGroupScopeIds,
  toggleSidebarEnvironmentScopeId,
  type SidebarEnvironmentIdentity,
  type SidebarEnvironmentScopeItem,
} from "./sidebarEnvironmentScope";

function EnvironmentScopeRowIcon(props: {
  readonly isSelected: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

export interface SidebarEnvironmentScopePickerProps {
  readonly environments: ReadonlyArray<SidebarEnvironmentIdentity>;
  readonly selectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly groups: EnvironmentGroups;
  readonly groupOverrides: ReadonlyMap<string, boolean>;
  readonly knownEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onChange: (environmentIds: readonly EnvironmentId[]) => void;
  readonly onSetGroupVisible: (groupId: string, visible: boolean) => void;
  readonly onResetGroupVisibility: () => void;
}

export function SidebarEnvironmentScopePicker({
  environments,
  selectedEnvironmentIds,
  environmentMachineById,
  groups,
  groupOverrides,
  knownEnvironmentIds,
  onChange,
  onSetGroupVisible,
  onResetGroupVisibility,
}: SidebarEnvironmentScopePickerProps) {
  const gt = useGT();
  const [menuState, dispatchMenu] = useReducer(reduceSidebarEnvironmentScopeMenuState, {
    open: false,
    query: "",
  });
  const filter = useComboboxFilter();
  const highlightedItemRef = useRef<SidebarEnvironmentScopeItem | null>(null);

  const items = buildSidebarEnvironmentScopeItems({
    allLabel: gt`All environments`,
    environments,
    groups,
    groupOverrides,
    knownEnvironmentIds,
  });
  const filteredItems = filterSidebarEnvironmentScopeItems({
    items,
    query: menuState.query,
    matches: (item, query) => filter.contains(item, query, (candidate) => candidate.label),
  });
  const selectedItem =
    selectedEnvironmentIds.length > 1
      ? null
      : (items.find(
          (item) => item.value === (selectedEnvironmentIds[0] ?? ALL_ENVIRONMENTS_SCOPE_VALUE),
        ) ?? items.find((item) => item.value === ALL_ENVIRONMENTS_SCOPE_VALUE)!);

  const selectedEnvironments = environments.filter((environment) =>
    selectedEnvironmentIds.includes(environment.environmentId),
  );
  const hiddenGroupCount = Object.entries(groups).filter(
    ([groupId, group]) => !(groupOverrides.get(groupId) ?? group.defaultVisible),
  ).length;

  const triggerLabel =
    selectedEnvironments.length > 0
      ? gt`Environments: ${{
          environments: selectedEnvironments.map((environment) => environment.label).join(", "),
        }}`
      : hiddenGroupCount > 0
        ? gt`Environments (${plural({ count: hiddenGroupCount }, { one: part`${{ count: hiddenGroupCount }} hidden group`, other: part`${{ count: hiddenGroupCount }} hidden groups` })})`
        : gt`Environments`;

  const applyItemSelection = (item: SidebarEnvironmentScopeItem, shiftKey: boolean) => {
    if (item.kind === "all") {
      onChange([]);
      return;
    }
    if (item.kind === "group") {
      if (item.savedMemberIds.length === 0) {
        onSetGroupVisible(item.groupId, !item.visible);
        return;
      }
      if (shiftKey) {
        const nextIds = toggleSidebarEnvironmentGroupScopeIds(
          selectedEnvironmentIds,
          item.savedMemberIds,
        );
        if (!item.visible && item.savedMemberIds.some((id) => nextIds.includes(id))) {
          onSetGroupVisible(item.groupId, true);
        }
        onChange(nextIds);
        return;
      }
      if (!item.visible) {
        onSetGroupVisible(item.groupId, true);
      }
      onChange(item.savedMemberIds);
      return;
    }
    if (shiftKey) {
      onChange(toggleSidebarEnvironmentScopeId(selectedEnvironmentIds, item.environmentId));
      return;
    }
    onChange([item.environmentId]);
  };

  const firstSelectedEnvironment = selectedEnvironments[0] ?? null;
  const triggerMachineKind = firstSelectedEnvironment
    ? (environmentMachineById.get(firstSelectedEnvironment.environmentId) ?? "server")
    : null;

  return (
    <Combobox
      items={items}
      filteredItems={filteredItems}
      autoHighlight
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      open={menuState.open}
      onOpenChange={(open, eventDetails) => {
        if (eventDetails.isCanceled) return;
        dispatchMenu({ type: "open-changed", open });
      }}
      onItemHighlighted={(item) => {
        highlightedItemRef.current = item ?? null;
      }}
      value={selectedItem}
      onValueChange={(item, eventDetails) => {
        if (!item) return;
        const shiftKey = eventDetails.event instanceof MouseEvent && eventDetails.event.shiftKey;
        if (shiftKey && item.kind !== "all") {
          // Canceling skips Base UI's commit, which would freeze the search query, and its close.
          eventDetails.cancel();
        }
        applyItemSelection(item, shiftKey);
      }}
    >
      <ComboboxTrigger
        aria-label={triggerLabel}
        render={<SidebarHeaderIconButton label={triggerLabel} />}
      >
        <span className="relative flex shrink-0">
          {triggerMachineKind !== null ? (
            <EnvironmentMachineIcon kind={triggerMachineKind} className="size-4" />
          ) : (
            <ServerIcon className="size-4" />
          )}
          {selectedEnvironments.length > 1 ? (
            <span className="pointer-events-none absolute -right-1.5 -bottom-1.5 grid min-w-3.5 place-items-center rounded-full bg-primary px-0.5 text-3xs leading-3.5 font-semibold text-primary-foreground ring-2 ring-sidebar">
              {selectedEnvironments.length}
            </span>
          ) : selectedEnvironments.length === 1 ? (
            <span className="pointer-events-none absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-primary ring-2 ring-sidebar" />
          ) : hiddenGroupCount > 0 ? (
            <span className="pointer-events-none absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-muted-foreground/70 ring-2 ring-sidebar" />
          ) : null}
        </span>
      </ComboboxTrigger>
      <ComboboxPopup
        align="start"
        collisionAvoidance={{ side: "flip", align: "shift" }}
        className="w-[min(18rem,var(--available-width))] overflow-hidden"
        finalFocus={(closeType) => closeType === "keyboard"}
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={gt`Search environments`}
          placeholder={gt`Search environments...`}
          value={menuState.query}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.shiftKey && event.key === "Enter") {
              const highlighted = highlightedItemRef.current;
              if (!highlighted || highlighted.kind === "all") return;
              event.preventDefault();
              applyItemSelection(highlighted, true);
            }
          }}
          onChange={(event) =>
            dispatchMenu({
              type: "query-changed",
              query: event.target.value,
            })
          }
        />
        <ComboboxEmpty>
          <T>No matching environments.</T>
        </ComboboxEmpty>
        <ComboboxList aria-multiselectable>
          {(item: SidebarEnvironmentScopeItem) => {
            if (item.kind === "all") {
              const isSelected = selectedEnvironmentIds.length === 0;
              return (
                <ComboboxItem
                  key={item.value}
                  hideIndicator
                  value={item}
                  aria-selected={isSelected}
                  data-selected={undefined}
                >
                  <EnvironmentScopeRowIcon isSelected={isSelected}>
                    <ServerIcon className="size-4 shrink-0" />
                  </EnvironmentScopeRowIcon>
                  <span className="min-w-0 truncate text-sm">{item.label}</span>
                  <span className="ml-auto size-7 shrink-0 sm:size-6" />
                </ComboboxItem>
              );
            }
            if (item.kind === "group") {
              const isSelected =
                item.visible &&
                isSidebarEnvironmentGroupSelected(selectedEnvironmentIds, item.savedMemberIds);
              const toggleLabel = item.visible
                ? gt`Hide ${{ group: item.label }} for this session`
                : gt`Show ${{ group: item.label }} for this session`;
              return (
                <ComboboxItem
                  key={item.value}
                  hideIndicator
                  value={item}
                  aria-selected={isSelected}
                  data-selected={undefined}
                >
                  <EnvironmentScopeRowIcon isSelected={isSelected}>
                    <LayersIcon className="size-4 shrink-0" />
                  </EnvironmentScopeRowIcon>
                  <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
                  {!item.visible ? (
                    <Badge variant="outline" size="sm">
                      <T>Hidden</T>
                    </Badge>
                  ) : null}
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    tabIndex={-1}
                    aria-label={toggleLabel}
                    title={toggleLabel}
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerUp={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.preventDefault()}
                    // Base UI items commit on mouseup once the popup has been open briefly.
                    onMouseUp={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onSetGroupVisible(item.groupId, !item.visible);
                    }}
                  >
                    {item.visible ? (
                      <EyeIcon className="size-3.5" />
                    ) : (
                      <EyeOffIcon className="size-3.5" />
                    )}
                  </Button>
                </ComboboxItem>
              );
            }
            const isSelected = selectedEnvironmentIds.includes(item.environmentId);
            const machineKind = environmentMachineById.get(item.environmentId) ?? "server";
            return (
              <ComboboxItem
                key={item.value}
                hideIndicator
                value={item}
                aria-selected={isSelected}
                data-selected={undefined}
              >
                <EnvironmentScopeRowIcon isSelected={isSelected}>
                  <EnvironmentMachineIcon kind={machineKind} className="size-4 shrink-0" />
                </EnvironmentScopeRowIcon>
                <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
                {item.groupLabel ? (
                  <span className="shrink-0 truncate text-xs text-muted-foreground">
                    {item.groupLabel}
                  </span>
                ) : (
                  <span className="ml-auto size-7 shrink-0 sm:size-6" />
                )}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
        {groupOverrides.size > 0 ? (
          <div className="flex items-center justify-end border-t border-border/70 px-2 py-1.5">
            <Button size="xs" variant="ghost-muted" onClick={() => onResetGroupVisibility()}>
              <T>Reset group visibility</T>
            </Button>
          </div>
        ) : null}
      </ComboboxPopup>
    </Combobox>
  );
}
