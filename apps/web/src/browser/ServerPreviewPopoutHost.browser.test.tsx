import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PREVIEW_POPOUT_WINDOW_NAME } from "@t3tools/contracts/preview";
import { createContext, useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const mocks = vi.hoisted(() => ({ mountedSurfaces: 0 }));

vi.mock(import("~/env"), () => ({ isElectron: true }));
vi.mock(import("./ServerBrowserSurface"), () => ({
  ServerBrowserPortalContainer: createContext<HTMLElement | null>(null),
  ServerBrowserSurface: ({ tabId }: { readonly tabId: string }) => {
    useEffect(() => {
      mocks.mountedSurfaces += 1;
      return () => {
        mocks.mountedSurfaces -= 1;
      };
    }, []);
    return <div data-testid="surface">{tabId}</div>;
  },
}));

import { ServerPreviewPopoutHost } from "./ServerPreviewPopoutHost";
import { closeServerPictureInPicture, openServerPictureInPicture } from "./serverPictureInPicture";

async function popOut() {
  const open = vi.spyOn(window, "open");
  await openServerPictureInPicture({
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    tabId: "tab",
    seed: null,
  });
  expect(open).toHaveBeenCalledWith("about:blank", PREVIEW_POPOUT_WINDOW_NAME, expect.any(String));
  const popout = open.mock.results[0]?.value as Window;
  open.mockRestore();
  return {
    popout,
    [Symbol.dispose]() {
      closeServerPictureInPicture();
    },
  };
}

it("renders the popped-out preview in its window until the user closes it", async () => {
  await using _screen = await render(<ServerPreviewPopoutHost />, { router: false });
  using opened = await popOut();
  const { popout } = opened;

  await expect
    .poll(() => popout.document.querySelector('[data-testid="surface"]')?.textContent)
    .toBe("tab");
  expect(mocks.mountedSurfaces).toBe(1);

  popout.close();
  await expect.poll(() => mocks.mountedSurfaces).toBe(0);
});

it("keeps the popped-out window on the app's theme and stylesheets", async () => {
  const root = document.documentElement;
  root.classList.add("dark");
  using opened = await popOut();
  const { popout } = opened;
  const style = document.createElement("style");
  try {
    expect(popout.document.documentElement.classList.contains("dark")).toBe(true);

    root.classList.remove("dark");
    style.textContent = ".popout-test { color: red; }";
    document.head.append(style);

    await expect.poll(() => popout.document.documentElement.classList.contains("dark")).toBe(false);
    await expect
      .poll(() =>
        Array.from(popout.document.querySelectorAll("style")).some(
          (copy) => copy.textContent === style.textContent,
        ),
      )
      .toBe(true);
  } finally {
    style.remove();
    root.classList.remove("dark");
  }
});
