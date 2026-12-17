import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import * as Result from "effect/Result";
import { msg, part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import type { MessageResolver } from "../../i18n/messages";
import type { ManageablePreferenceKey } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { Button } from "../../components/ui/Button";
import { parseSettingsFeedUrl } from "./settingsFeed";
import { refreshSettingsFeed, useManagedPreferenceKeys } from "./SettingsFeedSync";

const KEY_LABELS: Record<ManageablePreferenceKey, string> = {
  pullRequestHideTestFiles: msg("Hide test files in pull requests"),
  pullRequestMergeMethod: msg("Merge method"),
  liveActivitiesEnabled: msg("Live Activities"),
  themeId: msg("Theme"),
  lightThemeId: msg("Light theme"),
  darkThemeId: msg("Dark theme"),
  themeMode: msg("Appearance"),
  baseFontSize: msg("Text size"),
  terminalFontSize: msg("Terminal text size"),
  markdownFontSize: msg("Message text size"),
  codeFontSize: msg("Code text size"),
  codeWordBreak: msg("Wrap code"),
  composerEnterBehavior: msg("Return key"),
  followUpBehavior: msg("Follow-ups"),
  projectGroupingEnabled: msg("Project grouping"),
  projectGroupingMode: msg("Project grouping mode"),
  workingShelfEnabled: msg("Working shelf"),
  modelFavorites: msg("Favorite models"),
};

function formatUpdated(fetchedAt: number, resolve: MessageResolver): string {
  const minutes = Math.round((Date.now() - fetchedAt) / 60_000);
  if (minutes < 1) return resolve(msg("Updated just now"));
  if (minutes < 60) {
    return resolve(
      msg`${plural(
        { count: minutes },
        {
          one: part`Updated ${{ count: minutes }} min ago`,
          other: part`Updated ${{ count: minutes }} min ago`,
        },
      )}`,
    );
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return resolve(
      msg`${plural(
        { count: hours },
        {
          one: part`Updated ${{ count: hours }} h ago`,
          other: part`Updated ${{ count: hours }} h ago`,
        },
      )}`,
    );
  }
  const days = Math.round(hours / 24);
  return resolve(
    msg`${plural(
      { count: days },
      {
        one: part`Updated ${{ count: days }} day ago`,
        other: part`Updated ${{ count: days }} days ago`,
      },
    )}`,
  );
}

/** Tracks a settings file kept outside the app, such as one generated from dotfiles. */
export function SettingsFeedSection() {
  const gt = useGT();
  const messages = useMessages();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const managedKeys = useManagedPreferenceKeys();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  if (!AsyncResult.isSuccess(preferences)) return null;
  const feed = preferences.value.settingsFeed;

  const runRefresh = async (url: string) => {
    setRefreshing(true);
    await refreshSettingsFeed(url);
    setRefreshing(false);
  };

  const track = () => {
    const parsed = parseSettingsFeedUrl(draft, messages);
    if (Result.isFailure(parsed)) {
      setError(parsed.failure);
      return;
    }
    setError(null);
    setDraft("");
    void savePreferences({ settingsFeed: { url: parsed.success } });
    void runRefresh(parsed.success);
  };

  const confirmStop = () =>
    Dialog.confirm({
      title: gt`Stop tracking settings?`,
      message: gt`Settings it controlled go back to the values you chose on this device.`,
      confirmText: gt`Stop tracking`,
      destructive: true,
      onConfirm: () => {
        void savePreferences({ settingsFeed: undefined });
      },
    });

  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Settings feed`}>
        {feed === undefined ? (
          <View className="gap-3 p-4">
            <TextInput
              accessibilityLabel={gt`Settings feed address`}
              placeholder="https://…/settings.age"
              value={draft}
              onChangeText={(value) => {
                setDraft(value);
                setError(null);
              }}
              autoCorrect={false}
              autoCapitalize="none"
              keyboardType="url"
              returnKeyType="done"
              onSubmitEditing={track}
            />
            {error !== null ? (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {error}
              </Text>
            ) : null}
            <Button
              label={gt`Track settings`}
              disabled={draft.trim().length === 0}
              onPress={track}
            />
          </View>
        ) : (
          <>
            <View className="gap-1 p-4">
              <Text
                selectable
                className="font-mono text-xs text-foreground-muted"
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {feed.url}
              </Text>
              <Text className="text-sm text-foreground">
                {feed.fetchedAt === undefined
                  ? gt`Not loaded yet`
                  : formatUpdated(feed.fetchedAt, messages)}
              </Text>
              {feed.error !== undefined ? (
                <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                  {feed.error}
                </Text>
              ) : null}
              {managedKeys.size > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  {gt`Controls: ${{ keys: [...managedKeys].map((key) => messages(KEY_LABELS[key])).join(", ") }}`}
                </Text>
              ) : null}
            </View>
            <View className="ml-4 border-t border-border-subtle" />
            <Pressable
              accessibilityRole="button"
              disabled={refreshing}
              onPress={() => void runRefresh(feed.url)}
              className="p-4 active:opacity-70"
            >
              <Text className="text-base text-foreground">
                {refreshing ? gt`Refreshing…` : gt`Refresh now`}
              </Text>
            </Pressable>
            <View className="ml-4 border-t border-border-subtle" />
            <Pressable
              accessibilityRole="button"
              onPress={confirmStop}
              className="p-4 active:opacity-70"
            >
              <Text className="text-base text-danger-foreground">
                <T>Stop tracking</T>
              </Text>
            </Pressable>
          </>
        )}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Settings this file sets are read-only here and follow the file. An encrypted file opens
          with the fleet enrollment key.
        </T>
      </Text>
    </View>
  );
}
