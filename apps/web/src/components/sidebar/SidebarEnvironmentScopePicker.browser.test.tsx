import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";
import { SidebarEnvironmentScopePicker } from "./SidebarEnvironmentScopePicker";
import { SidebarProvider } from "../ui/sidebar";

const RYZEN = EnvironmentId.make("env-ryzen");
const MACBOOK = EnvironmentId.make("env-macbook");
const FAMILY = EnvironmentId.make("env-family");

function Harness() {
  const [selectedIds, setSelectedIds] = useState<readonly EnvironmentId[]>([]);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const groups = {
    personal: {
      label: "My machines",
      environmentIds: [RYZEN, MACBOOK],
      defaultVisible: true,
    },
    family: {
      label: "Family",
      environmentIds: [FAMILY],
      defaultVisible: false,
    },
  };
  const visibleEnvironments = [
    ...((overrides.get("personal") ?? true)
      ? [
          { environmentId: RYZEN, label: "Ryzen" },
          { environmentId: MACBOOK, label: "MacBook" },
        ]
      : []),
    ...((overrides.get("family") ?? false) ? [{ environmentId: FAMILY, label: "Family PC" }] : []),
  ];

  return (
    <SidebarProvider>
      <div data-testid="selected-ids">{selectedIds.join(",")}</div>
      <div data-testid="family-visible">{String(overrides.get("family") ?? false)}</div>
      <SidebarEnvironmentScopePicker
        environments={visibleEnvironments}
        selectedEnvironmentIds={selectedIds}
        environmentMachineById={
          new Map([
            [RYZEN, "desktop"],
            [MACBOOK, "laptop"],
            [FAMILY, "desktop"],
          ])
        }
        groups={groups}
        groupOverrides={overrides}
        knownEnvironmentIds={new Set([RYZEN, MACBOOK, FAMILY])}
        onChange={setSelectedIds}
        onSetGroupVisible={(groupId, visible) => {
          setOverrides((current) => new Map(current).set(groupId, visible));
        }}
        onResetGroupVisibility={() => setOverrides(new Map())}
      />
    </SidebarProvider>
  );
}

describe("SidebarEnvironmentScopePicker", () => {
  it("supports single-select, shift multi-select, inline group visibility toggles, and revealing a hidden group on click", async () => {
    await using screen = await render(<Harness />);

    const trigger = screen.getByRole("combobox", { name: "Environments (1 hidden group)" });
    await userEvent.click(trigger);

    await expect.element(page.getByRole("option", { name: /^Ryzen/ })).toBeVisible();
    await expect.element(page.getByRole("option", { name: /^Family/ })).toBeVisible();

    // Toggling visibility on the hidden group reveals its environments without closing or scoping.
    await userEvent.click(page.getByRole("button", { name: "Show Family for this session" }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("selected-ids")).toHaveTextContent("");
    await expect.element(page.getByRole("option", { name: /^Family PC/ })).toBeVisible();

    // Shift+click multi-selects individual environments while keeping the popup open.
    await userEvent.click(page.getByRole("option", { name: /^Ryzen/ }), { modifiers: ["Shift"] });
    await userEvent.click(page.getByRole("option", { name: /^MacBook/ }), {
      modifiers: ["Shift"],
    });
    await expect
      .element(screen.getByTestId("selected-ids"))
      .toHaveTextContent(`${RYZEN},${MACBOOK}`);

    // Resetting group visibility restores defaults.
    await userEvent.click(page.getByRole("button", { name: "Reset group visibility" }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("false");

    // Clicking a hidden group row reveals it and scopes to its saved members.
    await userEvent.click(page.getByRole("option", { name: /^Family/ }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("selected-ids")).toHaveTextContent(FAMILY);
  });
});
