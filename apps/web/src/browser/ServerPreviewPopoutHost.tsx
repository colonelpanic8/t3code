import { createPortal } from "react-dom";

import { showPreviewPopup } from "~/components/preview/showPreviewPopup";

import { ServerBrowserPortalContainer, ServerBrowserSurface } from "./ServerBrowserSurface";
import { serverPictureInPictureKey, useServerPreviewPopout } from "./serverPictureInPicture";

/** Renders a popped-out preview into its window, from the app's own connections and state. */
export function ServerPreviewPopoutHost() {
  const popout = useServerPreviewPopout();
  if (!popout) return null;
  const threadRef = { environmentId: popout.environmentId, threadId: popout.threadId };
  return createPortal(
    <ServerBrowserPortalContainer value={popout.container}>
      <ServerBrowserSurface
        key={serverPictureInPictureKey(popout.threadId, popout.tabId)}
        environmentId={popout.environmentId}
        threadId={popout.threadId}
        tabId={popout.tabId}
        visible
        followSize={false}
        onPopup={(popupTabId) => showPreviewPopup(threadRef, popupTabId, "floating")}
        className="size-full"
      />
    </ServerBrowserPortalContainer>,
    popout.container,
  );
}
