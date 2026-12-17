import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { CopyTextButton } from "../threads/CopyTextButton";
import { SettingsSection } from "../settings/components/SettingsSection";
import { FleetEnrollmentKeyField } from "./FleetEnrollmentKeyField";
import {
  type AgeRecipient,
  loadEnrollmentIdentity,
  removeEnrollmentIdentity,
} from "./fleetEnrollmentKey";

/**
 * Settings for the age identity that opens encrypted fleet enrollment files.
 * Only its public recipient is ever shown, for adding to the file's recipients.
 */
export function FleetEnrollmentKeySettings() {
  const gt = useGT();
  const messages = useMessages();
  // undefined while loading; null when no key is stored.
  const [recipient, setRecipient] = useState<AgeRecipient | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the stored key from secure storage on mount
  useEffect(() => {
    let active = true;
    void Effect.runPromise(Effect.result(loadEnrollmentIdentity())).then((result) => {
      if (!active) return;
      if (Result.isSuccess(result)) {
        setRecipient(Option.getOrNull(Option.map(result.success, (key) => key.recipient)));
      } else {
        setLoadFailed(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const confirmRemove = () =>
    Dialog.confirm({
      title: gt`Remove fleet enrollment key?`,
      message: gt`This device can no longer open fleet enrollment files until you import the key again. Environments you already added stay connected.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void Effect.runPromise(Effect.result(removeEnrollmentIdentity())).then((result) => {
          if (Result.isSuccess(result)) setRecipient(null);
          else Dialog.alert(gt`Could not remove the key`, result.failure.describe(messages));
        });
      },
    });

  if (recipient === undefined && !loadFailed) return null;

  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Fleet enrollment key`}>
        {recipient ? (
          <>
            <View className="flex-row items-center gap-3 p-4">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-base text-foreground">
                  <T>Public recipient</T>
                </Text>
                <Text
                  selectable
                  className="font-mono text-xs text-foreground-muted"
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {recipient}
                </Text>
              </View>
              <CopyTextButton accessibilityLabel={gt`Copy public recipient`} text={recipient} />
            </View>
            <View className="ml-4 border-t border-border-subtle" />
            <Pressable
              accessibilityRole="button"
              onPress={confirmRemove}
              className="p-4 active:opacity-70"
            >
              <Text className="text-base text-danger-foreground">
                <T>Remove key</T>
              </Text>
            </Pressable>
          </>
        ) : (
          <FleetEnrollmentKeyField
            onImported={(imported) => {
              setLoadFailed(false);
              setRecipient(imported);
            }}
          />
        )}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {loadFailed
          ? gt`The stored key could not be read. Import it again from your backup.`
          : gt`Opens encrypted fleet files. Paste the age identity from your backup; it stays on this device and is not included in device backups.`}
      </Text>
    </View>
  );
}
