import type { AgentProfileId } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT } from "gt-react";
import { memo, useRef } from "react";
import { EllipsisIcon } from "lucide-react";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator as MenuDivider,
  MenuTrigger,
} from "../ui/menu";
import {
  type AgentProfileControlProps,
  showsAgentProfileControl,
} from "./ComposerAgentProfileControl";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  showPermissions: boolean;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  /** Set while the profile block is folded into this menu. */
  agentProfile?: AgentProfileControlProps;
}) {
  const gt = useGT();
  const agentProfile = props.agentProfile;
  const composerFloatingLayerProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            size={size}
            className="shrink-0"
            aria-label={gt`More composer controls`}
            data-composer-shortcut={props.showPermissions ? "composer.mode" : undefined}
          />
        }
      >
        <ComposerControlIcon icon={EllipsisIcon} size={size} />
      </MenuTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {props.showPermissions ? (
          <ComposerPermissionsSection
            runtimeMode={props.runtimeMode}
            runtimeModeOptions={props.runtimeModeOptions}
            onRuntimeModeChange={props.onRuntimeModeChange}
          />
        ) : null}
        {agentProfile !== undefined && showsAgentProfileControl(agentProfile) ? (
          <>
            {props.showPermissions ? <MenuDivider /> : null}
            <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">
              {gt("Profile", { $context: "agent profile menu section" })}
            </div>
            <MenuRadioGroup
              value={agentProfile.agentProfile ?? ""}
              onValueChange={(value) =>
                agentProfile.onAgentProfileChange?.(value ? (value as AgentProfileId) : null)
              }
            >
              <MenuRadioItem value="" disabled={agentProfile.onAgentProfileChange === undefined}>
                {gt("Default", { $context: "agent profile option" })}
              </MenuRadioItem>
              {(agentProfile.onAgentProfileChange === undefined
                ? [agentProfile.agentProfile!]
                : agentProfile.agentProfiles
              ).map((profile) => (
                <MenuRadioItem
                  key={profile}
                  value={profile}
                  disabled={agentProfile.onAgentProfileChange === undefined}
                >
                  {profile}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
