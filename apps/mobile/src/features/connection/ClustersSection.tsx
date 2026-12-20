import { useAtomValue } from "@effect/atom-react";
import {
  type ClusterMemberSummary,
  type ClusterStatus,
  type ClusterSummary,
  clusterMemberStatus,
  clusterStatus,
} from "@t3tools/client-runtime/cluster";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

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
        {gt`Make one on a machine that is in the cluster with "t3 cluster invite --client".`}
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
            setError(null);
          }}
        />
      </View>
    </View>
  );
}
