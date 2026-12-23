import { useAtomValue } from "@effect/atom-react";
import {
  CLUSTER_INVITE_TTL_CHOICES,
  CLUSTER_SERVER_ROLE_CHOICES,
  type ClusterInviteTarget,
  clusterInviteFromQr,
  clusterInviteInstructions,
  clusterInviteRequest,
  clusterInviteShowsQr,
  clusterInviteUseText,
  clusterMemberWords,
  defaultClusterInviteTtlSeconds,
  parseClusterAddresses,
} from "@t3tools/client-runtime/cluster";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ClusterInfo,
  ClusterInviteCreated,
  ClusterInviteInfo,
  ClusterServerRole,
} from "@t3tools/contracts/cluster";
import * as DateTime from "effect/DateTime";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useRef, useState } from "react";
import { Linking, ScrollView, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { QrCodeView } from "../../components/ui/QrCodeView";
import { Sheet } from "../../components/ui/Sheet";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { deviceClusters } from "../../state/clusters";
import { environmentClusters } from "../../state/environmentClusters";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { LINK_ACCESS_CHOICES } from "../threads/LinkRequestCard";
import { ConnectionFormField } from "./ConnectionFormField";

/** A connected environment this app may manage the clusters of. */
export interface ClusterActionHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** What a failed cluster command says, or null when the user stopped it. */
export function useCommandFailure() {
  const m = useMessages();
  return (result: AtomCommandResult<unknown, unknown>): string | null => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
    const failure = squashAtomCommandFailure(result);
    return errorDisplayMessage(failure, m) ?? String(failure);
  };
}

export const formatTime = (time: DateTime.Utc) => formatEpochMillis(DateTime.toEpochMillis(time));

export const formatEpochMillis = (millis: number) =>
  new Date(millis).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export const accessLabel = (access: AuthMcpClientAccess, m: ReturnType<typeof useMessages>) => {
  const label = LINK_ACCESS_CHOICES.find((choice) => choice.access === access)?.label;
  return label === undefined ? access : m(label);
};

export function Note(props: { readonly tone?: "danger"; readonly children: ReactNode }) {
  return (
    <Text
      className={
        props.tone === "danger" ? "text-xs text-danger-foreground" : "text-xs text-foreground-muted"
      }
    >
      {props.children}
    </Text>
  );
}

export function GroupHeading(props: { readonly children: string }) {
  return <Text className="text-xs font-t3-bold text-foreground">{props.children}</Text>;
}

/** Why some of a cluster's actions are missing, one line each. */
export function ClusterNotes(props: {
  readonly cluster: ClusterInfo;
  readonly canManage: boolean;
}) {
  const { cluster } = props;
  const sharedIn = cluster.sharedFrom !== undefined;
  const cannotAdmit = cluster.standing === "member" && props.canManage && !cluster.canAdmit;
  if (!sharedIn && !cluster.managed && !cannotAdmit && !cluster.holdsCreatingKey) return null;
  return (
    <View className="gap-1">
      {cluster.holdsCreatingKey ? (
        <Note>
          <T>This environment created the cluster.</T>
        </Note>
      ) : null}
      {sharedIn ? (
        <Note>
          <T>
            This environment is here because a cluster it is in is shared with this one. It lets
            this cluster's members in and reaches none of them.
          </T>
        </Note>
      ) : null}
      {cluster.managed ? (
        <Note>
          <T>
            This membership is set in the environment's clusters file. Change what it offers, or
            leave, by editing that file.
          </T>
        </Note>
      ) : null}
      {cannotAdmit ? (
        <Note>
          <T>
            This environment may not invite or remove members, or share this cluster. A member that
            may can do it.
          </T>
        </Note>
      ) : null}
    </View>
  );
}

export function OpenInvitations(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly canRevoke: boolean;
}) {
  const { environmentId, cluster } = props;
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const invites = useEnvironmentQuery(
    environmentClusters.invites({ environmentId, input: { cluster: cluster.cluster } }),
  );
  const revoke = useAtomCommand(environmentClusters.revokeInvite, { reportFailure: false });
  const [revoking, setRevoking] = useState<string | null>(null);
  const revokeInvite = async (invite: ClusterInviteInfo) => {
    setRevoking(invite.inviteId);
    const description = commandFailure(
      await revoke({
        environmentId,
        input: { inviteId: invite.inviteId, cluster: cluster.cluster },
      }),
    );
    setRevoking(null);
    if (description !== null) Dialog.alert(gt`Could not end the invitation`, description);
  };
  return (
    <View className="gap-2.5">
      <GroupHeading>{gt`Open invitations`}</GroupHeading>
      {invites.error ? (
        <Note tone="danger">{invites.error}</Note>
      ) : !invites.data ? (
        <Note>
          <T>Loading invitations…</T>
        </Note>
      ) : invites.data.invites.length === 0 ? (
        <Note>
          <T>None. An invitation's code is shown once, when it is made.</T>
        </Note>
      ) : (
        invites.data.invites.map((invite) => (
          <View key={invite.inviteId} className="flex-row items-start gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm text-foreground">
                {clusterMemberWords({ ...invite, kind: invite.kind ?? "server" }, m).join(", ")}
              </Text>
              <Note>{clusterInviteUseText(invite, formatTime(invite.expiresAt), m)}</Note>
            </View>
            {props.canRevoke ? (
              <Button
                label={gt({ context: "verb, ends an open invitation" })`Revoke`}
                size="compact"
                tone="danger"
                loading={revoking === invite.inviteId}
                disabled={revoking !== null}
                onPress={() =>
                  void Dialog.confirm({
                    title: gt`End this invitation?`,
                    message: gt`Nobody else can join with it. Members it already let in stay.`,
                    confirmText: gt({ context: "verb, ends an open invitation" })`Revoke`,
                    destructive: true,
                    onConfirm: () => void revokeInvite(invite),
                  })
                }
              />
            ) : null}
          </View>
        ))
      )}
    </View>
  );
}

function SheetBody(props: {
  readonly title: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet title={props.title} onClose={props.onClose} dismissDisabled={props.busy}>
      <ScrollView
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
      >
        {props.children}
      </ScrollView>
    </Sheet>
  );
}

function SheetText(props: { readonly children: ReactNode }) {
  return (
    <Text className="font-sans text-sm leading-5 text-foreground-muted">{props.children}</Text>
  );
}

function SheetError(props: { readonly error: string | null }) {
  if (props.error === null) return null;
  return (
    <Text
      selectable
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="font-sans text-sm text-danger-foreground"
    >
      {props.error}
    </Text>
  );
}

function RoleChoices(props: {
  readonly value: ClusterServerRole;
  readonly disabled: boolean;
  readonly onChange: (role: ClusterServerRole) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsSection title={gt`How it joins`}>
      {CLUSTER_SERVER_ROLE_CHOICES.map((choice, index) => (
        <ListChoiceRow
          key={choice.role}
          label={m(choice.label)}
          description={m(choice.description)}
          selected={choice.role === props.value}
          separated={index > 0}
          disabled={props.disabled}
          onPress={() => props.onChange(choice.role)}
        />
      ))}
    </SettingsSection>
  );
}

function AccessChoices(props: {
  readonly title: string;
  readonly value: AuthMcpClientAccess;
  readonly disabled: boolean;
  readonly onChange: (access: AuthMcpClientAccess) => void;
}) {
  const m = useMessages();
  return (
    <SettingsSection title={props.title}>
      {LINK_ACCESS_CHOICES.map((choice, index) => (
        <ListChoiceRow
          key={choice.access}
          label={m(choice.label)}
          description={m(choice.description)}
          selected={choice.access === props.value}
          separated={index > 0}
          disabled={props.disabled}
          onPress={() => props.onChange(choice.access)}
        />
      ))}
    </SettingsSection>
  );
}

function InvitationField(props: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <ConnectionFormField
      label={gt`Invitation`}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      placeholder={gt`Paste the invitation code`}
      editable={!props.disabled}
      value={props.value}
      onChangeText={props.onChange}
    />
  );
}

/** Reads an invitation from a QR code into `onScanned`. */
function InvitationScanner(props: {
  readonly disabled: boolean;
  readonly onScanned: (invite: string) => void;
  readonly onError: (error: string | null) => void;
}) {
  const gt = useGT();
  const [scanning, setScanning] = useState(false);
  const [, requestCameraPermission] = useCameraPermissions();
  // The camera reports one code many times a second; only the first of a run counts.
  const lastScan = useRef<string | null>(null);
  const startScan = async () => {
    const permission = await requestCameraPermission();
    if (permission.granted) {
      lastScan.current = null;
      props.onError(null);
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
      props.onError(gt`That QR code is not a cluster invitation.`);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    props.onScanned(scanned);
    props.onError(null);
    setScanning(false);
  };
  return (
    <View className="gap-3">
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
        disabled={props.disabled}
        onPress={() => (scanning ? setScanning(false) : void startScan())}
        fullWidth
      />
    </View>
  );
}

const THIS_DEVICE = "this-device";

/** Joins this device, or one of the environments this app may manage, to a cluster. */
export function JoinSheet(props: {
  readonly hosts: ReadonlyArray<ClusterActionHost>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const { deviceLabel } = useAtomValue(deviceClusters.stateValueAtom);
  // The failure cause holds the request, and with it the invitation; keep it out of the console.
  const joinEnvironment = useAtomCommand(environmentClusters.join, {
    reportFailure: false,
    reportDefect: false,
  });
  const joinDevice = useAtomCommand(deviceClusters.join, {
    reportFailure: false,
    reportDefect: false,
  });
  const [who, setWho] = useState<string>(THIS_DEVICE);
  const [invite, setInvite] = useState("");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = props.hosts.find((each) => each.environmentId === who);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result =
      host === undefined
        ? await joinDevice({ invite: invite.trim(), ...(label.trim() === "" ? {} : { label }) })
        : await joinEnvironment({
            environmentId: host.environmentId,
            input: { invite: invite.trim(), role },
          });
    setBusy(false);
    if (result._tag === "Success") props.onClose();
    else setError(commandFailure(result));
  };
  return (
    <SheetBody title={gt`Join a cluster`} busy={busy} onClose={props.onClose}>
      <InvitationScanner disabled={busy} onScanned={setInvite} onError={setError} />
      <InvitationField value={invite} disabled={busy} onChange={setInvite} />
      <SheetText>
        {host === undefined ? (
          <T>Make one with Invite a device on a member of the cluster.</T>
        ) : (
          <T>
            Make one with Invite a machine on a member of the cluster, or with{" "}
            <Var>t3 cluster invite</Var>.
          </T>
        )}
      </SheetText>
      {props.hosts.length > 0 ? (
        <SettingsSection title={gt`What joins`}>
          {[{ environmentId: THIS_DEVICE, label: gt`This device` }, ...props.hosts].map(
            (each, index) => (
              <ListChoiceRow
                key={each.environmentId}
                label={each.label}
                selected={each.environmentId === who}
                separated={index > 0}
                disabled={busy}
                onPress={() => setWho(each.environmentId)}
              />
            ),
          )}
        </SettingsSection>
      ) : null}
      <SheetText>
        {host === undefined ? (
          <T>
            This app connects to every machine in the cluster, now and as machines join it. Each
            machine lists this device in its Sharing & access, and removing this device from the
            cluster signs it out of all of them.
          </T>
        ) : (
          <T>
            This joins <Var>{host.label}</Var>, not this app. Members' agents can work on it, and
            its agents can work on the other machines.
          </T>
        )}
      </SheetText>
      {host === undefined ? (
        <>
          <ConnectionFormField
            label={gt`Name for this device`}
            placeholder={deviceLabel}
            maxLength={120}
            editable={!busy}
            value={label}
            onChangeText={setLabel}
          />
          <SheetText>
            <T>What the cluster's other members see this device as.</T>
          </SheetText>
        </>
      ) : (
        <RoleChoices value={role} disabled={busy} onChange={setRole} />
      )}
      <SheetError error={error} />
      <Button
        label={gt({ context: "verb, joins a cluster" })`Join`}
        tone="primary"
        loading={busy}
        disabled={invite.trim() === ""}
        onPress={() => void submit()}
        fullWidth
      />
      <Button label={gt`Cancel`} disabled={busy} onPress={props.onClose} fullWidth />
    </SheetBody>
  );
}

/** Creates a cluster on one of the environments this app may manage. */
export function CreateSheet(props: {
  readonly hosts: ReadonlyArray<ClusterActionHost>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const create = useAtomCommand(environmentClusters.create, { reportFailure: false });
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [offer, setOffer] = useState<AuthMcpClientAccess>("full-access");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = props.hosts.find((each) => each.environmentId === picked) ?? props.hosts[0];
  const submit = async () => {
    if (host === undefined) return;
    setBusy(true);
    setError(null);
    const result = await create({
      environmentId: host.environmentId,
      input: { name: name.trim(), offer },
    });
    setBusy(false);
    if (result._tag === "Success") props.onClose();
    else setError(commandFailure(result));
  };
  return (
    <SheetBody title={gt`Create a cluster`} busy={busy} onClose={props.onClose}>
      <SheetText>
        <T>
          The machine you pick becomes its first member and may invite the others. Each machine and
          device joins with an invitation.
        </T>
      </SheetText>
      <ConnectionFormField
        label={gt({ context: "the name of a cluster" })`Name`}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="personal"
        maxLength={120}
        editable={!busy}
        value={name}
        onChangeText={setName}
      />
      {props.hosts.length > 1 && host !== undefined ? (
        <SettingsSection title={gt`First member`}>
          {props.hosts.map((each, index) => (
            <ListChoiceRow
              key={each.environmentId}
              label={each.label}
              selected={each.environmentId === host.environmentId}
              separated={index > 0}
              disabled={busy}
              onPress={() => setPicked(each.environmentId)}
            />
          ))}
        </SettingsSection>
      ) : null}
      <AccessChoices
        title={gt`What members' agents may do there`}
        value={offer}
        disabled={busy}
        onChange={setOffer}
      />
      <SheetError error={error} />
      <Button
        label={gt({ context: "verb, creates a cluster" })`Create`}
        tone="primary"
        loading={busy}
        disabled={name.trim() === "" || host === undefined}
        onPress={() => void submit()}
        fullWidth
      />
      <Button label={gt`Cancel`} disabled={busy} onPress={props.onClose} fullWidth />
    </SheetBody>
  );
}

export function ShareSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  // The failure cause holds the request, and with it the invitation; keep it out of the console.
  const share = useAtomCommand(environmentClusters.share, {
    reportFailure: false,
    reportDefect: false,
  });
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await share({
      environmentId: props.environmentId,
      input: { cluster: props.cluster.cluster, invite: invite.trim() },
    });
    setBusy(false);
    if (result._tag === "Success") props.onClose();
    else setError(commandFailure(result));
  };
  return (
    <SheetBody
      title={gt`Share ${{ name: props.cluster.name }} with another cluster`}
      busy={busy}
      onClose={props.onClose}
    >
      <SheetText>
        <T>
          Every machine in <Var>{props.cluster.name}</Var>, including ones added later, lets the
          other cluster's members in. This cluster gets no access to their machines. Every member
          here can read the invitation.
        </T>
      </SheetText>
      <InvitationField value={invite} disabled={busy} onChange={setInvite} />
      <SheetText>
        <T>Paste an invitation the other cluster made with Invite another cluster.</T>
      </SheetText>
      <SheetError error={error} />
      <Button
        label={gt({ context: "verb, shares a cluster" })`Share`}
        tone="primary"
        loading={busy}
        disabled={invite.trim() === ""}
        onPress={() => void submit()}
        fullWidth
      />
      <Button label={gt`Cancel`} disabled={busy} onPress={props.onClose} fullWidth />
    </SheetBody>
  );
}

/** What an environment offers the cluster's members, and the addresses it announces. */
export function OfferingSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly onClose: () => void;
}) {
  const { environmentId, cluster } = props;
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const configure = useAtomCommand(environmentClusters.configure, { reportFailure: false });
  const [addresses, setAddresses] = useState((cluster.urls ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typed = parseClusterAddresses(addresses);
  const addressesChanged = typed.join("\n") !== (cluster.urls ?? []).join("\n");
  const run = async (input: Omit<Parameters<typeof configure>[0]["input"], "cluster">) => {
    setBusy(true);
    setError(null);
    const result = await configure({
      environmentId,
      input: { cluster: cluster.cluster, ...input },
    });
    setBusy(false);
    setError(commandFailure(result));
  };
  return (
    <SheetBody title={gt`What this environment offers`} busy={busy} onClose={props.onClose}>
      <AccessChoices
        title={gt`What members' agents may do here`}
        value={cluster.offer}
        disabled={busy}
        onChange={(offer) => {
          if (offer !== cluster.offer) void run({ offer });
        }}
      />
      <ConnectionFormField
        label={gt`Addresses members reach it at`}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        keyboardType="url"
        placeholder="https://machine.tailnet.ts.net"
        editable={!busy}
        value={addresses}
        onChangeText={setAddresses}
      />
      <SheetText>
        {cluster.urls === undefined ? (
          <T>
            The environment announces the addresses its server finds, preferring its Tailscale HTTPS
            name.
          </T>
        ) : (
          <T>Only these addresses are announced, in place of the ones the server finds.</T>
        )}{" "}
        {gt`Separate several addresses with commas.`}
      </SheetText>
      <SheetError error={error} />
      <Button
        label={gt`Save addresses`}
        tone="primary"
        loading={busy}
        disabled={!addressesChanged || typed.length === 0}
        onPress={() => void run({ urls: [...typed] })}
        fullWidth
      />
      {cluster.urls === undefined ? null : (
        <Button
          label={gt`Reset to automatic`}
          disabled={busy}
          onPress={() => void run({ urls: null })}
          fullWidth
        />
      )}
      <Button label={gt`Done`} disabled={busy} onPress={props.onClose} fullWidth />
    </SheetBody>
  );
}

/** Makes an invitation for one kind of member: a machine, a device or another cluster. */
export function InviteSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: Pick<ClusterInfo, "cluster" | "name">;
  readonly target: ClusterInviteTarget;
  readonly onClose: () => void;
}) {
  const { environmentId, cluster, target } = props;
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  // The answer is a credential; keep it out of the console.
  const invite = useAtomCommand(environmentClusters.invite, {
    reportFailure: false,
    reportDefect: false,
  });
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [admit, setAdmit] = useState(false);
  const [reusable, setReusable] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState(defaultClusterInviteTtlSeconds(target));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ClusterInviteCreated | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await invite({
      environmentId,
      input: clusterInviteRequest({
        cluster: cluster.cluster,
        target,
        role,
        admit,
        reusable,
        ttlSeconds,
      }),
    });
    setBusy(false);
    if (result._tag === "Success") setCreated(result.value);
    else setError(commandFailure(result));
  };
  if (created !== null) {
    return (
      <SheetBody
        title={gt`Invitation to ${{ name: cluster.name }}`}
        busy={false}
        onClose={props.onClose}
      >
        <CreatedInvitation target={target} invite={created} onClose={props.onClose} />
      </SheetBody>
    );
  }
  const title =
    target === "server"
      ? gt`Invite a machine to ${{ name: cluster.name }}`
      : target === "client"
        ? gt`Invite a device to ${{ name: cluster.name }}`
        : gt`Invite another cluster to ${{ name: cluster.name }}`;
  return (
    <SheetBody title={title} busy={busy} onClose={props.onClose}>
      <SheetText>
        <T>
          Nothing joins by being added here. The invited machine or device redeems the invitation
          itself, while this environment's server is running.
        </T>
      </SheetText>
      {target === "server" ? (
        <>
          <RoleChoices value={role} disabled={busy} onChange={setRole} />
          <SettingsSection>
            <SettingsSwitchRow
              label={gt`May invite and remove members`}
              subtitle={gt`It can also share the cluster with another one.`}
              value={role !== "provideOnly" && admit}
              disabled={busy || role === "provideOnly"}
              onValueChange={setAdmit}
            />
          </SettingsSection>
        </>
      ) : null}
      {target === "cluster" ? null : (
        <SettingsSection>
          <SettingsSwitchRow
            label={gt({ context: "an invitation any number of members can use" })`Reusable`}
            subtitle={gt`Any number of members can join with it until it expires, as a clusters file needs. Anyone who reads it can join.`}
            value={reusable}
            disabled={busy}
            onValueChange={setReusable}
          />
        </SettingsSection>
      )}
      <SettingsSection title={gt`Expires after`}>
        {CLUSTER_INVITE_TTL_CHOICES.map((choice, index) => (
          <ListChoiceRow
            key={choice.seconds}
            label={m(choice.label)}
            selected={choice.seconds === ttlSeconds}
            separated={index > 0}
            disabled={busy}
            onPress={() => setTtlSeconds(choice.seconds)}
          />
        ))}
      </SettingsSection>
      <SheetError error={error} />
      <Button
        label={gt`Make invitation`}
        tone="primary"
        loading={busy}
        onPress={() => void submit()}
        fullWidth
      />
      <Button label={gt`Cancel`} disabled={busy} onPress={props.onClose} fullWidth />
    </SheetBody>
  );
}

function CopyBlock(props: {
  readonly label: string;
  readonly value: string;
  readonly copyLabel: string;
  readonly primary?: boolean;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await tryCopyTextWithHaptic(props.value, { target: "cluster invitation" })) {
      setCopied(true);
    } else {
      Dialog.alert(gt`Could not copy the invitation`, gt`Select it and copy it.`);
    }
  };
  return (
    <View className="gap-2">
      <GroupHeading>{props.label}</GroupHeading>
      <View className="rounded-2xl bg-grouped-card p-4">
        <Text selectable className="font-mono text-xs text-foreground">
          {props.value}
        </Text>
      </View>
      <Button
        label={copied ? gt`Copied` : props.copyLabel}
        {...(props.primary ? { tone: "primary" as const } : {})}
        onPress={() => void copy()}
        fullWidth
      />
    </View>
  );
}

/** The one time an invitation's code is shown: it is not kept, so it cannot be shown again. */
function CreatedInvitation(props: {
  readonly target: ClusterInviteTarget;
  readonly invite: ClusterInviteCreated;
  readonly onClose: () => void;
}) {
  const { invite, target } = props;
  const gt = useGT();
  const m = useMessages();
  const share = () => {
    Share.share({ message: invite.token }).catch(() => {
      Dialog.alert(gt`Could not share the invitation`, gt`Copy it instead.`);
    });
  };
  return (
    <>
      <SheetText>
        {gt`Copy it now. It is shown once and expires ${{ time: formatTime(invite.expiresAt) }}.`}
      </SheetText>
      {clusterInviteShowsQr(target, invite.token) ? (
        <View className="items-center gap-2">
          <View className="rounded-2xl bg-white p-3">
            <QrCodeView
              value={invite.token}
              size={240}
              accessibilityLabel={gt`Cluster invitation. Scan to copy it on the device`}
            />
          </View>
          <SheetText>
            <T>On the device, choose Join a cluster and scan this.</T>
          </SheetText>
        </View>
      ) : null}
      {target === "server" ? (
        <CopyBlock
          label={gt`Run this on the other machine`}
          value={`t3 cluster join ${invite.token}`}
          copyLabel={gt`Copy command`}
          primary
        />
      ) : null}
      <CopyBlock
        label={gt`Invitation`}
        value={invite.token}
        copyLabel={gt`Copy invitation`}
        primary={target !== "server"}
      />
      <SheetText>{clusterInviteInstructions(target, m)}</SheetText>
      <Button
        label={gt({ context: "verb, opens the system share sheet" })`Share`}
        onPress={share}
        fullWidth
      />
      <Button label={gt`Done`} onPress={props.onClose} fullWidth />
    </>
  );
}
