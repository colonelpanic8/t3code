import { useAtomValue } from "@effect/atom-react";
import {
  type ClusterMemberSummary,
  type ClusterStatus,
  type ClusterSummary,
  clusterInviteFromQr,
  clusterMemberStatus,
  clusterStatus,
} from "@t3tools/client-runtime/cluster";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { deviceClusters } from "../../state/clusters";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionFormField } from "./ConnectionFormField";
import { ConnectionStatusDot, type ConnectionStatusDotState } from "./ConnectionStatusDot";

const TONE_DOT_STATE: Record<ClusterStatus["tone"], ConnectionStatusDotState> = {
  ok: "connected",
  idle: "available",
  problem: "error",
};

/** What a failed cluster command says, or null when the user stopped it. */
export function useCommandFailure() {
  const m = useMessages();
  return (result: AtomCommandResult<unknown, unknown>): string | null => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
    const failure = squashAtomCommandFailure(result);
    return errorDisplayMessage(failure, m) ?? String(failure);
  };
}

export function ClustersSection() {
  const gt = useGT();
  const { clusters } = useAtomValue(deviceClusters.stateValueAtom);
  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Clusters · This device`}>
        {clusters.map((cluster) => (
          <ClusterRows key={cluster.cluster} cluster={cluster} />
        ))}
        <JoinCluster />
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {gt`A cluster is a group of your machines and devices that trust each other. Join one with an invitation and this app connects to every machine in it, with no pairing code for each.`}{" "}
        {gt`This app is the member here. To manage the clusters an environment is in, open that environment above.`}
      </Text>
    </View>
  );
}

function ClusterRows({ cluster }: { readonly cluster: ClusterSummary }) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const sync = useAtomCommand(deviceClusters.sync, { reportFailure: false });
  const leave = useAtomCommand(deviceClusters.leave, { reportFailure: false });
  const [busy, setBusy] = useState<"sync" | "leave" | null>(null);
  const ended = cluster.standing === "ended";
  const status = clusterStatus(cluster, m);

  const syncNow = async () => {
    setBusy("sync");
    const description = commandFailure(await sync(cluster.cluster));
    setBusy(null);
    if (description !== null) {
      Dialog.alert(gt`Could not sync ${{ name: cluster.name }}`, description);
    }
  };
  const leaveCluster = async () => {
    setBusy("leave");
    const description = commandFailure(await leave(cluster.cluster));
    setBusy(null);
    if (description !== null) {
      Dialog.alert(
        ended
          ? gt`Could not remove ${{ name: cluster.name }}`
          : gt`Could not leave ${{ name: cluster.name }}`,
        description,
      );
    }
  };
  const confirmLeave = () => {
    void Dialog.confirm({
      title: ended ? gt`Remove ${{ name: cluster.name }}?` : gt`Leave ${{ name: cluster.name }}?`,
      message: ended
        ? gt`The machines it added are removed from this app too.`
        : gt`This device is signed out of its machines, and the ones it added are removed from this app.`,
      confirmText: ended
        ? gt({ context: "verb, removes an ended cluster from this app" })`Remove`
        : gt({ context: "verb, leaves a cluster" })`Leave`,
      destructive: true,
      onConfirm: () => void leaveCluster(),
    });
  };

  return (
    <View className="gap-3 p-4">
      <View className="gap-0.5">
        <Text className="text-base font-t3-bold text-foreground">{cluster.name}</Text>
        <Text
          className={
            status.tone === "problem"
              ? "text-xs text-danger-foreground"
              : "text-xs text-foreground-muted"
          }
        >
          {status.text}
        </Text>
      </View>
      <View className="gap-2" accessibilityLabel={gt`Members of ${{ name: cluster.name }}`}>
        {cluster.members.map((member) => (
          <ClusterMemberRow key={member.key} member={member} />
        ))}
      </View>
      <View className="flex-row gap-2">
        {ended ? null : (
          <Button
            label={gt`Sync now`}
            size="compact"
            loading={busy === "sync"}
            disabled={busy !== null}
            onPress={() => void syncNow()}
          />
        )}
        <Button
          label={
            ended
              ? gt({ context: "verb, removes an ended cluster from this app" })`Remove`
              : gt({ context: "verb, leaves a cluster" })`Leave`
          }
          size="compact"
          tone="danger"
          loading={busy === "leave"}
          disabled={busy !== null}
          onPress={confirmLeave}
        />
      </View>
    </View>
  );
}

function ClusterMemberRow({ member }: { readonly member: ClusterMemberSummary }) {
  const m = useMessages();
  const status = clusterMemberStatus(member, m);
  return (
    <View className="flex-row items-start gap-2">
      <View className="pt-0.5">
        <ConnectionStatusDot state={TONE_DOT_STATE[status.tone]} pulse={false} size={7} />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm text-foreground" numberOfLines={1}>
          {member.label}
        </Text>
        <Text
          className={
            status.tone === "problem"
              ? "text-xs text-danger-foreground"
              : "text-xs text-foreground-muted"
          }
        >
          {status.text}
        </Text>
      </View>
    </View>
  );
}

function JoinCluster() {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const { deviceLabel } = useAtomValue(deviceClusters.stateValueAtom);
  const join = useAtomCommand(deviceClusters.join, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [, requestCameraPermission] = useCameraPermissions();
  // The camera reports one code many times a second; only the first of a run counts.
  const lastScan = useRef<string | null>(null);

  const startScan = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      lastScan.current = null;
      setError(null);
      setScanning(true);
      return;
    }
    if (permission.canAskAgain) return;
    Dialog.alert(
      gt`Camera access needed`,
      gt`Camera access was denied for this app. Open Settings to enable it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const handleScan = ({ data }: { readonly data: string }) => {
    if (data === lastScan.current) return;
    lastScan.current = data;
    const scanned = clusterInviteFromQr(data);
    if (scanned === undefined) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(gt`That QR code is not a cluster invitation.`);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setInvite(scanned);
    setError(null);
    setScanning(false);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await join({ invite, ...(label.trim() === "" ? {} : { label }) });
    setBusy(false);
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    setInvite("");
    setLabel("");
    setScanning(false);
    setOpen(false);
  };

  if (!open) {
    return (
      <View className="p-4">
        <Button
          label={gt`Join a cluster`}
          icon="plus"
          size="compact"
          onPress={() => setOpen(true)}
        />
      </View>
    );
  }
  return (
    <View className="gap-3 p-4">
      {scanning ? (
        <View className="h-64 overflow-hidden rounded-2xl bg-black">
          <CameraView
            active
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={handleScan}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : null}
      <Button
        label={scanning ? gt`Stop scanning` : gt`Scan QR code`}
        icon="qrcode.viewfinder"
        size="compact"
        disabled={busy}
        onPress={() => (scanning ? setScanning(false) : void startScan())}
      />
      <ConnectionFormField
        label={gt`Invitation`}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={gt`Paste the invitation code`}
        editable={!busy}
        value={invite}
        onChangeText={setInvite}
      />
      <Text className="text-xs text-foreground-muted">
        {gt`Make one on a machine that is in the cluster with "t3 cluster invite --client", or under Clusters on that environment's page, and scan its QR code.`}
      </Text>
      <ConnectionFormField
        label={gt`Name for this device`}
        placeholder={deviceLabel}
        maxLength={120}
        editable={!busy}
        value={label}
        onChangeText={setLabel}
      />
      <Text className="text-xs text-foreground-muted">
        {gt`What the cluster's other members see this device as.`}
      </Text>
      {error === null ? null : (
        <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
          {error}
        </Text>
      )}
      <View className="flex-row gap-2">
        <Button
          label={gt({ context: "verb, joins a cluster" })`Join`}
          size="compact"
          tone="primary"
          loading={busy}
          disabled={invite.trim() === ""}
          onPress={() => void submit()}
        />
        <Button
          label={gt`Cancel`}
          size="compact"
          disabled={busy}
          onPress={() => {
            setOpen(false);
            setScanning(false);
            setError(null);
          }}
        />
      </View>
    </View>
  );
}
