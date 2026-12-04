import {
  createPreviewFramePainter,
  createPreviewStreamClient,
  type PreviewStreamClient,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PREVIEW_POPOUT_WINDOW_NAME } from "@t3tools/contracts/preview";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { previewPdfAssetUrl } from "@t3tools/shared/preview";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { m } from "~/i18n/messages";
import { readPreviewStreamAccess } from "~/state/previewStream";
import { readPreparedConnection } from "~/state/session";
import { previewStateAtom, type ThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";

interface WebKitVideo {
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
}

/** A preview shown in its own window, where the app renders an interactive surface. */
export interface ServerPreviewPopout {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly container: HTMLElement;
}

interface ActivePictureInPicture {
  readonly key: string;
  readonly stop: () => void;
  readonly popout: ServerPreviewPopout | null;
}

interface OpenInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly seed: HTMLCanvasElement | null;
}

const POPOUT_WIDTH = 480;
const POPOUT_CONTROL_BAR_HEIGHT = 33;

// Owns its stream outside React so the floating window survives panel unmounts.
let active: ActivePictureInPicture | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const serverPictureInPictureKey = (threadId: string, tabId: string) =>
  JSON.stringify([threadId, tabId]);

export function supportsServerPictureInPicture(): boolean {
  if (typeof document === "undefined") return false;
  if (isElectron) return true;
  if (typeof HTMLCanvasElement.prototype.captureStream !== "function") return false;
  const video = HTMLVideoElement.prototype as HTMLVideoElement & WebKitVideo;
  return (
    (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") ||
    typeof video.webkitSetPresentationMode === "function"
  );
}

export function useServerPictureInPictureKey(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => active?.key ?? null,
    () => null,
  );
}

export function useServerPreviewPopout(): ServerPreviewPopout | null {
  return useSyncExternalStore(
    subscribe,
    () => active?.popout ?? null,
    () => null,
  );
}

export function closeServerPictureInPicture(): void {
  const current = active;
  active = null;
  current?.stop();
  emit();
}

/** Reports the tab's page title until stopped, and leaves when the tab shows a PDF. */
function watchPreview(
  input: OpenInput,
  onLeave: () => void,
  onTitle?: (title: string | null) => void,
): () => void {
  const atom = previewStateAtom(scopedThreadKey(input));
  const update = (state: ThreadPreviewState) => {
    const navigation = state.sessions[input.tabId]?.navStatus;
    if (
      navigation?._tag === "Success" &&
      // The base the client loads asset PDFs through now; a connection can change route.
      previewPdfAssetUrl(
        navigation.url,
        readPreparedConnection(input.environmentId)?.httpBaseUrl ?? null,
      ) !== null
    ) {
      // PDFs render in the client and cannot appear in the server's stream.
      onLeave();
      return;
    }
    onTitle?.(navigation && navigation._tag !== "Idle" ? navigation.title || null : null);
  };
  const stop = appAtomRegistry.subscribe(atom, update);
  update(appAtomRegistry.get(atom));
  return stop;
}

const isStyleNode = (node: Node | null) =>
  node instanceof HTMLStyleElement ||
  (node instanceof HTMLLinkElement && node.rel === "stylesheet");

/** Gives `target` the app's stylesheets and root theme attributes, and keeps them current. */
function mirrorAppearance(source: Document, target: Document): () => void {
  const base = target.createElement("base");
  base.href = source.baseURI;
  target.head.append(base);
  let copies: Node[] = [];
  const syncStyles = () => {
    for (const copy of copies) target.head.removeChild(copy);
    copies = Array.from(source.querySelectorAll('style, link[rel="stylesheet"]'), (node) =>
      target.head.appendChild(target.importNode(node, true)),
    );
  };
  const syncRoot = () => {
    const from = source.documentElement;
    const to = target.documentElement;
    for (const { name } of Array.from(to.attributes)) {
      if (!from.hasAttribute(name)) to.removeAttribute(name);
    }
    for (const { name, value } of Array.from(from.attributes)) to.setAttribute(name, value);
  };
  syncStyles();
  syncRoot();
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.target === source.documentElement)) syncRoot();
    if (
      records.some(
        (record) =>
          isStyleNode(record.target) ||
          isStyleNode(record.target.parentNode) ||
          Array.from(record.addedNodes).some(isStyleNode) ||
          Array.from(record.removedNodes).some(isStyleNode),
      )
    ) {
      syncStyles();
    }
  });
  observer.observe(source.documentElement, { attributes: true });
  observer.observe(source.head, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

// Electron has no Document Picture-in-Picture, and a video one cannot take input, so the
// desktop opens a same-origin window that the app renders an interactive surface into.
function openServerPreviewWindow(input: OpenInput): void {
  closeServerPictureInPicture();
  const seed = input.seed && input.seed.width > 0 && input.seed.height > 0 ? input.seed : null;
  const height =
    Math.round(POPOUT_WIDTH * (seed ? seed.height / seed.width : 10 / 16)) +
    POPOUT_CONTROL_BAR_HEIGHT;
  const popout = window.open(
    "about:blank",
    PREVIEW_POPOUT_WINDOW_NAME,
    `popup,width=${POPOUT_WIDTH},height=${height}`,
  );
  if (!popout) throw new Error(m(msg("The preview window could not be opened.")));
  const stopMirroring = mirrorAppearance(document, popout.document);
  const fallbackTitle = m(msg("Browser preview"));
  popout.document.title = fallbackTitle;
  popout.document.body.style.cssText = "margin:0;height:100vh;overflow:hidden";
  const container = popout.document.createElement("div");
  container.style.cssText = "height:100%";
  popout.document.body.append(container);

  let stopWatchingPreview = () => {};
  const onLeave = () => {
    if (active === current) closeServerPictureInPicture();
  };
  const current: ActivePictureInPicture = {
    key: serverPictureInPictureKey(input.threadId, input.tabId),
    popout: {
      environmentId: input.environmentId,
      threadId: input.threadId,
      tabId: input.tabId,
      container,
    },
    stop: () => {
      stopWatchingPreview();
      stopMirroring();
      popout.removeEventListener("pagehide", onLeave);
      window.removeEventListener("pagehide", onLeave);
      popout.close();
    },
  };
  popout.addEventListener("pagehide", onLeave);
  // The window outlives a reload of the app that renders into it.
  window.addEventListener("pagehide", onLeave);
  active = current;
  emit();
  stopWatchingPreview = watchPreview(input, onLeave, (title) => {
    popout.document.title = title ?? fallbackTitle;
  });
  if (active !== current) stopWatchingPreview();
}

/** Open during user activation, seeding the popout with the currently visible frame. */
export async function openServerPictureInPicture(input: OpenInput): Promise<void> {
  if (isElectron) {
    openServerPreviewWindow(input);
    return;
  }
  closeServerPictureInPicture();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const seed = input.seed && input.seed.width > 0 && input.seed.height > 0 ? input.seed : null;
  canvas.width = seed?.width ?? 640;
  canvas.height = seed?.height ?? 400;
  // The capture emits a frame per draw, so the seed is drawn after it starts.
  const stream = canvas.captureStream();
  if (seed) context?.drawImage(seed, 0, 0);
  else context?.fillRect(0, 0, canvas.width, canvas.height);
  const video = document.createElement("video") as HTMLVideoElement & WebKitVideo;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  // Safari only floats a video that is in the document.
  video.style.cssText =
    "position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(video);

  const painter = createPreviewFramePainter(canvas);
  let client: PreviewStreamClient | null = null;
  let stopped = false;
  let refusals = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopWatchingPreview = () => {};
  const onLeave = () => {
    if (active === current) closeServerPictureInPicture();
  };
  const connect = async (refresh: boolean) => {
    const access = await readPreviewStreamAccess(input.environmentId, refresh);
    if (stopped) return;
    if (!access) {
      closeServerPictureInPicture();
      return;
    }
    client = createPreviewStreamClient(
      {
        access,
        threadId: input.threadId,
        tabId: input.tabId,
        maxWidth: 1280,
        maxHeight: 1280,
        interactive: false,
      },
      {
        onFrame: (jpeg) => {
          refusals = 0;
          painter.paint(jpeg);
        },
        onViewport: () => undefined,
        onConnectedChange: () => undefined,
        onUnauthorized: () => {
          if (stopped) return;
          if (refusals >= 5) {
            onLeave();
            return;
          }
          retryTimer = setTimeout(() => void connect(true), 1_000 * 2 ** refusals++);
        },
        onGone: onLeave,
        onHostSetup: onLeave,
        onUnavailable: onLeave,
      },
    );
  };

  const onPresentationMode = () => {
    if (video.webkitPresentationMode !== "picture-in-picture") onLeave();
  };
  const current: ActivePictureInPicture = {
    key: serverPictureInPictureKey(input.threadId, input.tabId),
    popout: null,
    stop: () => {
      stopped = true;
      stopWatchingPreview();
      if (retryTimer !== null) clearTimeout(retryTimer);
      client?.stop();
      painter.stop();
      video.removeEventListener("leavepictureinpicture", onLeave);
      video.removeEventListener("webkitpresentationmodechanged", onPresentationMode);
      if (document.pictureInPictureElement === video) {
        void document.exitPictureInPicture().catch(() => undefined);
      } else if (video.webkitPresentationMode === "picture-in-picture") {
        video.webkitSetPresentationMode?.("inline");
      }
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
      video.remove();
    },
  };
  active = current;
  emit();

  try {
    await video.play();
    if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise((resolve) =>
        video.addEventListener("loadedmetadata", resolve, { once: true }),
      );
    }
    if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
      video.addEventListener("leavepictureinpicture", onLeave);
      await video.requestPictureInPicture();
    } else {
      video.addEventListener("webkitpresentationmodechanged", onPresentationMode);
      video.webkitSetPresentationMode?.("picture-in-picture");
    }
  } catch (error) {
    if (stopped) return;
    onLeave();
    throw error;
  }
  if (active === current) {
    stopWatchingPreview = watchPreview(input, onLeave);
    if (active === current) void connect(false);
    else stopWatchingPreview();
  }
}
