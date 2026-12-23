import appCss from "../../index.css?inline";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";
import { SidebarEnvironmentFilter } from "./SidebarEnvironmentFilter";

const RYZEN = EnvironmentId.make("env-ryzen");
const MACBOOK = EnvironmentId.make("env-macbook");
const FAMILY = EnvironmentId.make("env-family");
const STUDIO = EnvironmentId.make("env-studio");

const GROUPS = [
  { groupId: "personal", label: "My machines", environmentIds: [RYZEN, MACBOOK], defaults: true },
  { groupId: "family", label: "Family", environmentIds: [FAMILY], defaults: false },
] as const;

function Harness() {
  const [excluded, setExcluded] = useState<ReadonlySet<EnvironmentId>>(() => new Set([STUDIO]));
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const groups = GROUPS.map((group) => ({
    groupId: group.groupId,
    label: group.label,
    environmentIds: group.environmentIds,
    visible: overrides.get(group.groupId) ?? group.defaults,
  }));
  const hidden = new Set(groups.flatMap((group) => (group.visible ? [] : group.environmentIds)));
  const environments = [
    { environmentId: RYZEN, label: "Ryzen" },
    { environmentId: MACBOOK, label: "MacBook" },
    { environmentId: FAMILY, label: "Family PC" },
    { environmentId: STUDIO, label: "Studio" },
  ].filter((environment) => !hidden.has(environment.environmentId));
  return (
    <>
      <div data-testid="excluded">{[...excluded].toSorted().join(",")}</div>
      <SidebarEnvironmentFilter
        label="Environments"
        selectedCount={environments.filter((e) => !excluded.has(e.environmentId)).length}
        environments={environments}
        excludedEnvironmentIds={excluded}
        machineByEnvironmentId={new Map()}
        primaryEnvironmentId={null}
        onChange={setExcluded}
        groups={groups}
        canResetGroupVisibility={overrides.size > 0}
        onSetGroupVisible={(groupId, visible) =>
          setOverrides((current) => new Map(current).set(groupId, visible))
        }
        onResetGroupVisibility={() => setOverrides(new Map())}
      />
    </>
  );
}

describe("SidebarEnvironmentFilter groups", () => {
  it("toggles session visibility, focuses a group and resets visibility", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    await using screen = await render(<Harness />);

    const showFamily = page.getByRole("checkbox", { name: "Show Family for this session" });
    await expect.element(showFamily).not.toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Family PC" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Show only Family" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Reset visibility" }))
      .not.toBeInTheDocument();

    await showFamily.click();
    await expect.element(page.getByRole("checkbox", { name: "Family PC" })).toBeChecked();
    await expect.element(page.getByRole("button", { name: "Show only Family" })).toBeVisible();

    // Focusing a group keeps earlier exclusions and hides every listed non-member.
    await userEvent.click(page.getByRole("button", { name: "Show only My machines" }));
    await expect
      .element(screen.getByTestId("excluded"))
      .toHaveTextContent([FAMILY, STUDIO].toSorted().join(","));

    await page.getByRole("button", { name: "Reset visibility" }).click();
    await expect.element(showFamily).not.toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Family PC" })).not.toBeInTheDocument();
  });
});
