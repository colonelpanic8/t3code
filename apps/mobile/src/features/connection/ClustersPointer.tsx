import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";

import { deviceClusters } from "../../state/clusters";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsSection } from "../settings/components/SettingsSection";

/** Where the clusters went: a row opening their own page. */
export function ClustersPointer() {
  const gt = useGT();
  const { clusters } = useAtomValue(deviceClusters.stateValueAtom);
  return (
    <SettingsSection
      footer={gt`Clusters, which connect your machines and devices to each other, have their own page.`}
    >
      <SettingsRow
        icon="point.3.connected.trianglepath.dotted"
        label={gt`Clusters`}
        value={`${clusters.length}`}
        valuePosition="trailing"
        target="SettingsClusters"
      />
    </SettingsSection>
  );
}
