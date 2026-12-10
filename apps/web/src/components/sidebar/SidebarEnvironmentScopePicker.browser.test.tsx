import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";
import { SidebarEnvironmentScopePicker } from "./SidebarEnvironmentScopePicker";
import { SidebarProvider } from "../ui/sidebar";
import Sidebar from "../Sidebar";
import { makeThreadFixture } from "../../test-fixtures";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useUiStateStore } from "../../uiStateStore";
import type { Project } from "../../types";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const RYZEN = EnvironmentId.make("env-ryzen");
const MACBOOK = EnvironmentId.make("env-macbook");
const FAMILY = EnvironmentId.make("env-family");

function makeProject(environmentId: EnvironmentId, id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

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

    await expect.element(screen.getByRole("option", { name: /^Ryzen/ })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: /^Family/ })).toBeVisible();

    // Toggling visibility on the hidden group reveals its environments without closing or scoping.
    await userEvent.click(screen.getByRole("button", { name: "Show Family for this session" }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("selected-ids")).toHaveTextContent("");
    await expect.element(screen.getByRole("option", { name: /^Family PC/ })).toBeVisible();

    // Shift+click multi-selects individual environments while keeping the popup open.
    await userEvent.click(screen.getByRole("option", { name: /^Ryzen/ }), { modifiers: ["Shift"] });
    await userEvent.click(screen.getByRole("option", { name: /^MacBook/ }), {
      modifiers: ["Shift"],
    });
    await expect
      .element(screen.getByTestId("selected-ids"))
      .toHaveTextContent(`${RYZEN},${MACBOOK}`);

    // Resetting group visibility restores defaults.
    await userEvent.click(screen.getByRole("button", { name: "Reset group visibility" }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("false");

    // Clicking a hidden group row reveals it and scopes to its saved members.
    await userEvent.click(screen.getByRole("option", { name: /^Family/ }));
    await expect.element(screen.getByTestId("family-visible")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("selected-ids")).toHaveTextContent(FAMILY);
  });
});

describe("Sidebar environment filtering", () => {
  it("filters listed threads to the chosen environment and clears from the empty state", async () => {
    using stack = new DisposableStack();
    const initialUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(initialUi, true));
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    useUiStateStore.getState().setSidebarEnvironmentScopeIds([]);

    const ryzenProject = makeProject(RYZEN, "app");
    const macProject = makeProject(MACBOOK, "docs");
    const ryzenThread = makeThreadFixture({
      environmentId: RYZEN,
      projectId: ryzenProject.id,
      id: ThreadId.make("thread-ryzen"),
      title: "Ryzen build fix",
    });
    const macThread = makeThreadFixture({
      environmentId: MACBOOK,
      projectId: macProject.id,
      id: ThreadId.make("thread-mac"),
      title: "MacBook design notes",
    });

    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: RYZEN, label: "Ryzen" },
      { environmentId: MACBOOK, label: "MacBook" },
      { environmentId: FAMILY, label: "Family PC" },
    ]);
    vi.mocked(useProjects).mockReturnValue([ryzenProject, macProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([ryzenThread, macThread]);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Ryzen build fix")).toBeVisible();
    await expect.element(screen.getByText("MacBook design notes")).toBeVisible();

    await userEvent.click(screen.getByRole("combobox", { name: "Environments" }));
    await userEvent.click(screen.getByRole("option", { name: "Ryzen" }));

    await expect.element(screen.getByText("Ryzen build fix")).toBeVisible();
    await expect.element(screen.getByText("MacBook design notes")).not.toBeInTheDocument();

    // Filter to an environment with no threads and clear via the empty-state button.
    await userEvent.click(screen.getByRole("combobox", { name: "Environments: Ryzen" }));
    await userEvent.click(screen.getByRole("option", { name: "Family PC" }));

    await expect.element(screen.getByText("No threads on Family PC yet")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show all environments" }));
    await expect.element(screen.getByText("Ryzen build fix")).toBeVisible();
    await expect.element(screen.getByText("MacBook design notes")).toBeVisible();
  });
});
