import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg, part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";

async function importGroupsFromFile(
  importDocument: (document: string) => Promise<void>,
  setImporting: (importing: boolean) => void,
) {
  setImporting(true);
  try {
    const { getDocumentAsync } = await import("expo-document-picker");
    const { File } = await import("expo-file-system");
    const result = await getDocumentAsync({
      type: "application/json",
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const file = result.assets[0];
    if (!file) return;
    await importDocument(await new File(file.uri).text());
  } catch (error) {
    const m = await getMessages();
    Dialog.alert(
      m(msg("Could not import groups")),
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    setImporting(false);
  }
}

export function EnvironmentGroupsSettings() {
  const gt = useGT();
  const state = useAtomValue(environmentCatalog.groups.stateAtom);
  const setVisible = useAtomCommand(environmentCatalog.groups.setVisible);
  const reset = useAtomCommand(environmentCatalog.groups.resetVisibility);
  const importDocument = useAtomCommand(environmentCatalog.groups.importDocument);
  const refresh = useAtomRefresh(environmentCatalog.groups.definitionsAtom);
  const [importing, setImporting] = useState(false);

  const importGroups = () =>
    importGroupsFromFile(async (document) => {
      const imported = await importDocument(document);
      if (imported._tag === "Failure") {
        const error = squashAtomCommandFailure(imported);
        Dialog.alert(
          gt`Could not import groups`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }, setImporting);

  return (
    <View className="mb-5">
      <SettingsSection
        title={gt`Environment groups`}
        footer={gt`Visibility lasts until the app restarts. Hidden environments stay connected and their work keeps running.`}
      >
        {state.failed ? (
          <SettingsRow icon="arrow.clockwise" label={gt`Retry loading groups`} onPress={refresh} />
        ) : null}
        {Object.entries(state.groups).map(([id, group]) => {
          const count = group.environmentIds.length;
          return (
            <SettingsSwitchRow
              key={id}
              label={gt`Show ${{ label: group.label }}`}
              subtitle={
                group.defaultVisible
                  ? gt`${plural(
                      { count },
                      {
                        one: part`${{ count }} environment · Visible by default`,
                        other: part`${{ count }} environments · Visible by default`,
                      },
                    )}`
                  : gt`${plural(
                      { count },
                      {
                        one: part`${{ count }} environment · Hidden by default`,
                        other: part`${{ count }} environments · Hidden by default`,
                      },
                    )}`
              }
              value={state.overrides.get(id) ?? group.defaultVisible}
              onValueChange={(visible) => void setVisible({ groupId: id, visible })}
            />
          );
        })}
        <SettingsRow
          icon="arrow.clockwise"
          label={gt`Reset visibility`}
          disabled={state.overrides.size === 0}
          onPress={() => void reset()}
        />
        <SettingsRow
          icon="folder"
          label={gt`Import groups`}
          disabled={importing}
          onPress={() => void importGroups()}
        />
      </SettingsSection>
    </View>
  );
}
