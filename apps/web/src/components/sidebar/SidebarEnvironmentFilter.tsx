import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, FocusIcon, LayersIcon, ServerIcon } from "lucide-react";
import { useId, useState } from "react";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";

export interface SidebarEnvironmentGroupOption {
  readonly groupId: string;
  readonly label: string;
  readonly visible: boolean;
  readonly environmentIds: readonly EnvironmentId[];
}

export function SidebarEnvironmentFilter(props: {
  readonly label: string;
  readonly selectedCount: number;
  readonly environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly onChange: (excludedIds: ReadonlySet<EnvironmentId>) => void;
  readonly groups: readonly SidebarEnvironmentGroupOption[];
  readonly canResetGroupVisibility: boolean;
  readonly onSetGroupVisible: (groupId: string, visible: boolean) => void;
  readonly onResetGroupVisibility: () => void;
}) {
  const gt = useGT();
  const allSelected = props.selectedCount === props.environments.length;
  const [expanded, setExpanded] = useState(!allSelected);
  const panelId = useId();

  return (
    <div className="shrink-0 border-t border-border/70 p-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-7 sm:text-sm"
      >
        <ServerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span dir="auto" className="min-w-0 flex-1 truncate">
          {props.label}
        </span>
        {expanded ? (
          <ChevronUpIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded ? (
        <div
          id={panelId}
          role="group"
          aria-label={gt`Filter environments`}
          className="max-h-[min(14rem,calc(var(--available-height)-10rem))] overflow-y-auto"
        >
          <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-base hover:bg-accent sm:min-h-7 sm:text-sm">
            <Checkbox
              checked={allSelected}
              indeterminate={!allSelected && props.selectedCount > 0}
              onCheckedChange={(checked) =>
                props.onChange(
                  checked
                    ? new Set()
                    : new Set([
                        ...props.excludedEnvironmentIds,
                        ...props.environments.map((environment) => environment.environmentId),
                      ]),
                )
              }
            />
            <span>{gt`All environments`}</span>
          </label>
          {props.environments.map((environment) => (
            <label
              key={environment.environmentId}
              className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-base hover:bg-accent sm:min-h-7 sm:text-sm"
            >
              <Checkbox
                checked={!props.excludedEnvironmentIds.has(environment.environmentId)}
                onCheckedChange={(checked) => {
                  const next = new Set(props.excludedEnvironmentIds);
                  if (checked) next.delete(environment.environmentId);
                  else next.add(environment.environmentId);
                  props.onChange(next);
                }}
              />
              <EnvironmentMachineIcon
                aria-hidden
                kind={props.machineByEnvironmentId.get(environment.environmentId) ?? "server"}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span dir="auto" className="min-w-0 flex-1 truncate">
                {environment.label}
              </span>
              {environment.environmentId === props.primaryEnvironmentId ? (
                <span className="text-xs text-muted-foreground">{gt`This machine`}</span>
              ) : null}
            </label>
          ))}
          {props.groups.length > 0 ? (
            <div
              role="group"
              aria-label={gt`Environment groups`}
              className="mt-1 border-t border-border/70 pt-1"
            >
              <div className="flex min-h-7 items-center gap-2 px-2 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{gt`Environment groups`}</span>
                {props.canResetGroupVisibility ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => props.onResetGroupVisibility()}
                  >
                    <T>Reset visibility</T>
                  </Button>
                ) : null}
              </div>
              {props.groups.map((group) => {
                const members = new Set(group.environmentIds);
                const canShowOnly =
                  group.visible &&
                  props.environments.some((environment) => members.has(environment.environmentId));
                return (
                  <div
                    key={group.groupId}
                    className="flex min-h-8 items-center gap-1 rounded-sm pe-1 hover:bg-accent sm:min-h-7"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1 text-base sm:text-sm">
                      <Checkbox
                        aria-label={gt`Show ${{ label: group.label }} for this session`}
                        checked={group.visible}
                        onCheckedChange={(checked) =>
                          props.onSetGroupVisible(group.groupId, checked)
                        }
                      />
                      <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{group.label}</span>
                    </label>
                    {canShowOnly ? (
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Show only ${{ label: group.label }}`}
                        title={gt`Show only ${{ label: group.label }}`}
                        onClick={() =>
                          props.onChange(
                            new Set(
                              [
                                ...props.excludedEnvironmentIds,
                                ...props.environments.map(
                                  (environment) => environment.environmentId,
                                ),
                              ].filter((environmentId) => !members.has(environmentId)),
                            ),
                          )
                        }
                      >
                        <FocusIcon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
