import { T, msg, useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { m, type MessageResolver } from "../../i18n/messages";
import { useVoiceLiveState, useVoiceLiveTargets, type VoiceLiveTarget } from "./useVoiceLive";
import { startVoiceCall, stopVoiceCall, toggleVoiceMute } from "./voiceLiveSession.native";
import { voiceLiveStoreActions, type VoiceLiveStatus } from "./voiceLiveStore";

/**
 * Mounted once in App.tsx beside OverlayPortalHost, not as an RN Modal (a separate native
 * window that steals focus; see components/OverlayPortal.tsx), so the call banner persists
 * across all navigation.
 */
export function VoiceLiveSurface() {
  const state = useVoiceLiveState();
  const showBanner = state.status !== "idle" || state.error !== null;
  if (!state.pickerOpen && !showBanner) {
    return null;
  }
  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      {showBanner ? <VoiceLiveBanner /> : null}
      {state.pickerOpen ? <VoiceLivePicker /> : null}
    </View>
  );
}

function voiceLiveTone(
  status: Exclude<VoiceLiveStatus, "idle">,
  resolve: MessageResolver = m,
): StatusTone {
  switch (status) {
    case "requesting-permission":
      return {
        label: resolve(msg({ context: "voice call status" })`Starting`),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "connecting":
      return {
        label: resolve(msg({ context: "voice call status" })`Connecting`),
        pillClassName: "bg-primary/15",
        textClassName: "text-primary-text",
      };
    case "active":
      return {
        label: resolve(msg({ context: "voice call status" })`Live`),
        pillClassName: "bg-primary",
        textClassName: "text-primary-foreground",
      };
    case "ending":
      return {
        label: resolve(msg({ context: "voice call status" })`Ending`),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

function voiceLiveErrorTone(resolve: MessageResolver = m): StatusTone {
  return {
    label: resolve(msg({ context: "voice call status" })`Error`),
    pillClassName: "bg-danger",
    textClassName: "text-danger-foreground",
  };
}

function VoiceLiveBanner() {
  const state = useVoiceLiveState();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();

  const bottomOffset = insets.bottom + 12;

  if (state.status === "idle") {
    if (state.error === null) {
      return null;
    }
    return (
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0"
        style={{ bottom: bottomOffset, paddingHorizontal: 12 }}
      >
        <GlassSurface style={{ borderRadius: 24 }}>
          <View className="flex-row items-center gap-3 px-4 py-3">
            <StatusPill {...voiceLiveErrorTone(m)} size="compact" />
            <Text className="flex-1 text-sm text-foreground" numberOfLines={2}>
              {state.error}
            </Text>
            <Pressable
              accessibilityLabel={gt`Dismiss Live Voice error`}
              accessibilityRole="button"
              hitSlop={10}
              onPress={voiceLiveStoreActions.dismissError}
            >
              <SymbolView
                name="xmark"
                size={15}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
            </Pressable>
          </View>
        </GlassSurface>
      </View>
    );
  }

  const tone = voiceLiveTone(state.status, m);
  const lastTranscript = state.transcripts[state.transcripts.length - 1] ?? null;

  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0"
      style={{ bottom: bottomOffset, paddingHorizontal: 12 }}
    >
      <GlassSurface style={{ borderRadius: 24 }}>
        <View className="px-4 py-3">
          <Pressable
            accessibilityLabel={
              state.expanded ? gt`Collapse Live Voice transcript` : gt`Expand Live Voice transcript`
            }
            accessibilityRole="button"
            onPress={() => voiceLiveStoreActions.setExpanded(!state.expanded)}
            className="gap-1"
          >
            <View className="flex-row items-center gap-2.5">
              <StatusPill {...tone} size="compact" />
              <Text className="flex-1 text-sm font-t3-medium text-foreground" numberOfLines={1}>
                {state.environmentLabel ?? gt`Live Voice`}
              </Text>
            </View>
            {state.expanded ? null : lastTranscript ? (
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {lastTranscript.role === "user"
                  ? gt`You: ${{ text: lastTranscript.text }}`
                  : lastTranscript.text}
              </Text>
            ) : (
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {state.status === "active" ? gt`Listening…` : gt`Setting up the call…`}
              </Text>
            )}
          </Pressable>

          {state.expanded ? (
            <ScrollView style={{ maxHeight: 280 }} className="mt-2">
              {state.transcripts.length === 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>No transcript yet.</T>
                </Text>
              ) : (
                state.transcripts.map((line) => (
                  <View key={line.id} className="mb-1.5">
                    <Text className="text-2xs font-t3-bold uppercase tracking-wide text-foreground-muted">
                      {line.role === "user"
                        ? gt({ context: "speaker in a voice call transcript" })`You`
                        : gt({ context: "speaker in a voice call transcript" })`Agent`}
                    </Text>
                    <Text className="text-sm text-foreground" selectable>
                      {line.text}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          ) : null}

          <View className="mt-2.5 flex-row items-center justify-end gap-2.5">
            <ControlPill
              accessibilityLabel={state.muted ? gt`Unmute microphone` : gt`Mute microphone`}
              icon={state.muted ? "mic.slash.fill" : "mic.fill"}
              onPress={toggleVoiceMute}
            />
            <ControlPill
              accessibilityLabel={gt`End Live Voice call`}
              icon="stop.fill"
              onPress={stopVoiceCall}
              variant="danger"
            />
          </View>
        </View>
      </GlassSurface>
    </View>
  );
}

function VoiceLivePicker() {
  const targets = useVoiceLiveTargets();
  const insets = useSafeAreaInsets();
  const gt = useGT();

  const handleSelect = (target: VoiceLiveTarget) => {
    voiceLiveStoreActions.closePicker();
    void startVoiceCall(target);
  };

  return (
    <View className="absolute inset-0">
      <Pressable
        accessibilityLabel={gt`Close Live Voice picker`}
        className="absolute inset-0 bg-black/40"
        onPress={voiceLiveStoreActions.closePicker}
      />
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0"
        style={{ bottom: insets.bottom + 12, paddingHorizontal: 12 }}
      >
        <GlassSurface style={{ borderRadius: 28 }}>
          <View className="px-5 py-4">
            <View className="flex-row items-center gap-2.5">
              <SymbolView
                name="waveform"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <Text className="flex-1 text-base font-t3-bold text-foreground">
                <T>Live Voice</T>
              </Text>
              <Pressable
                accessibilityLabel={gt`Close`}
                accessibilityRole="button"
                hitSlop={10}
                onPress={voiceLiveStoreActions.closePicker}
              >
                <SymbolView
                  name="xmark"
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </Pressable>
            </View>
            <Text className="mt-1 text-sm text-foreground-muted">
              <T>
                Talk to an agent that can see and act on all of your connected environments. Pick
                the environment that hosts the call.
              </T>
            </Text>
            <View className="mt-3 gap-2">
              {targets.length === 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>
                    No connected environment supports Live Voice. Update your T3 Code servers to
                    enable it.
                  </T>
                </Text>
              ) : (
                targets.map((target) => (
                  <Pressable
                    key={target.environmentId}
                    accessibilityLabel={gt`Start Live Voice on ${{ label: target.label }}`}
                    accessibilityRole="button"
                    onPress={() => handleSelect(target)}
                    className="min-h-12 flex-row items-center gap-3 rounded-2xl bg-subtle px-4 py-3"
                  >
                    <SymbolView
                      name="server.rack"
                      size={16}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                    <Text className="flex-1 text-base text-foreground" numberOfLines={1}>
                      {target.label}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-foreground-muted"
                      type="monochrome"
                    />
                  </Pressable>
                ))
              )}
            </View>
          </View>
        </GlassSurface>
      </View>
    </View>
  );
}
