import { AudioLinesIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { memo } from "react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useEnvironments, type EnvironmentPresentation } from "../state/environments";
import { startVoiceLiveCall, VOICE_LIVE_INSECURE_CONTEXT_REASON } from "./voiceLiveSession";
import { useVoiceLiveStore } from "./voiceLiveStore";

/**
 * Sidebar-footer launcher for Live Voice. Lists connected environments whose
 * server advertises the `voiceLive` capability; explains itself when disabled
 * instead of failing silently.
 */
export const VoiceLiveButton = memo(function VoiceLiveButton() {
  const { environments } = useEnvironments();
  const status = useVoiceLiveStore((state) => state.status);
  const { isMobile, setOpenMobile } = useSidebar();
  const gt = useGT();
  const m = useMessages();

  const eligibleHosts = environments.filter(
    (environment) =>
      environment.serverConfig?.environment.capabilities.voiceLive === true &&
      environment.connection.phase === "connected",
  );

  const startCall = (host: EnvironmentPresentation) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void startVoiceLiveCall({ environmentId: host.environmentId, label: host.label });
  };

  const callActive = status === "connecting" || status === "active";
  const disabledReason = callActive
    ? gt`A call is already active`
    : !window.isSecureContext
      ? m(VOICE_LIVE_INSECURE_CONTEXT_REASON)
      : eligibleHosts.length === 0
        ? gt`No connected host supports Live Voice`
        : null;

  if (disabledReason !== null) {
    return (
      <SidebarMenuItem className="shrink-0">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton aria-label={gt`Live Voice`} disabled size="icon">
                <AudioLinesIcon />
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side="top">{disabledReason}</TooltipPopup>
        </Tooltip>
      </SidebarMenuItem>
    );
  }

  if (eligibleHosts.length === 1) {
    const host = eligibleHosts[0]!;
    return (
      <SidebarMenuItem className="shrink-0">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton
                aria-label={gt`Live Voice`}
                onClick={() => startCall(host)}
                size="icon"
              >
                <AudioLinesIcon />
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side="top">{gt`Start a call on ${{ label: host.label }}`}</TooltipPopup>
        </Tooltip>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem className="shrink-0">
      <Menu>
        <MenuTrigger render={<SidebarMenuButton aria-label={gt`Live Voice`} size="icon" />}>
          <AudioLinesIcon />
        </MenuTrigger>
        <MenuPopup align="start" side="top">
          {eligibleHosts.map((host) => (
            <MenuItem key={host.environmentId} onClick={() => startCall(host)}>
              <span className="truncate">{host.label}</span>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </SidebarMenuItem>
  );
});
