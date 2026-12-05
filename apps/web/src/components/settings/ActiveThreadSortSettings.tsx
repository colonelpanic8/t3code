import { SidebarActiveSortKey, type SidebarActiveSortCriterion } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const FIRST = msg("First");
const LAST = msg("Last");
const NEWEST_FIRST = msg("Newest first");
const OLDEST_FIRST = msg("Oldest first");

const SORT_KEYS: Record<
  SidebarActiveSortKey,
  { readonly label: string; readonly forward: string; readonly reversed: string }
> = {
  needs_input: { label: msg("Needs your input"), forward: FIRST, reversed: LAST },
  working: { label: msg("Working"), forward: FIRST, reversed: LAST },
  unread: { label: msg("Unread result"), forward: FIRST, reversed: LAST },
  last_user_message: {
    label: msg("Your last message"),
    forward: NEWEST_FIRST,
    reversed: OLDEST_FIRST,
  },
  last_activity: { label: msg("Last activity"), forward: NEWEST_FIRST, reversed: OLDEST_FIRST },
  created: { label: msg("Created"), forward: NEWEST_FIRST, reversed: OLDEST_FIRST },
  manual: {
    label: msg("Manual arrangement"),
    forward: msg("As arranged"),
    reversed: msg("Reversed"),
  },
};

export function ActiveThreadSortRow() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const criteria = settings.sidebarActiveThreadSort;
  const save = (sidebarActiveThreadSort: ReadonlyArray<SidebarActiveSortCriterion>) =>
    updateSettings({ sidebarActiveThreadSort });
  const move = (index: number, offset: -1 | 1) => {
    const next = [...criteria];
    const [moved] = next.splice(index, 1);
    next.splice(index + offset, 0, moved!);
    save(next);
  };
  const unused = SidebarActiveSortKey.literals.filter(
    (key) => !criteria.some((criterion) => criterion.key === key),
  );

  return (
    <SettingsRow
      {...searchableSetting("active-thread-order")}
      description={gt`How the Active list is ordered. Each criterion breaks ties left by the ones above it; with none, the built-in order applies. Dragging in Active works only while Manual arrangement is first.`}
      resetAction={
        criteria.length === 0 ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset active thread order to default`}
            onClick={() => save([])}
          />
        )
      }
    >
      <div className="flex flex-col gap-1.5 pt-3 pb-2">
        {criteria.map((criterion, index) => {
          const keyLabels = SORT_KEYS[criterion.key];
          const labels = {
            label: m(keyLabels.label),
            forward: m(keyLabels.forward),
            reversed: m(keyLabels.reversed),
          };
          const position = index + 1;
          return (
            <div
              key={criterion.key}
              role="group"
              aria-label={gt`Sort criterion ${{ position }}: ${{ label: labels.label }}`}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="w-5 text-xs text-muted-foreground tabular-nums">{index + 1}.</span>
              <span className="min-w-36 text-sm">{labels.label}</span>
              <Select
                value={criterion.reverse ? "reversed" : "forward"}
                onValueChange={(value) =>
                  save(
                    criteria.map((candidate, at) =>
                      at === index ? { ...candidate, reverse: value === "reversed" } : candidate,
                    ),
                  )
                }
              >
                <SelectTrigger
                  size="sm"
                  className="w-36"
                  aria-label={gt`${{ label: labels.label }} direction`}
                >
                  <SelectValue>{criterion.reverse ? labels.reversed : labels.forward}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="forward">
                    {labels.forward}
                  </SelectItem>
                  <SelectItem hideIndicator value="reversed">
                    {labels.reversed}
                  </SelectItem>
                </SelectPopup>
              </Select>
              <div className="ml-auto flex items-center gap-1">
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Move ${{ label: labels.label }} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Move ${{ label: labels.label }} down`}
                  disabled={index === criteria.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt`Remove ${{ label: labels.label }}`}
                  onClick={() => save(criteria.filter((_, at) => at !== index))}
                >
                  <XIcon />
                </Button>
              </div>
            </div>
          );
        })}
        {unused.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {unused.map((key) => (
              <Button
                key={key}
                variant="ghost-muted"
                size="compact"
                onClick={() => save([...criteria, { key, reverse: false }])}
              >
                <PlusIcon />
                {m(SORT_KEYS[key].label)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </SettingsRow>
  );
}
