import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import {
  CLUSTER_INVITE_TARGET_CHOICES,
  CLUSTER_INVITE_TTL_CHOICES,
  CLUSTER_SERVER_ROLE_CHOICES,
  type ClusterInviteTarget,
  clusterInviteInstructions,
  clusterInviteRequest,
  clusterHasOtherMachines,
  clusterInviteShowsQr,
  clusterInviteUseText,
  clusterMemberWords,
  defaultClusterInviteTtlSeconds,
  parseClusterAddresses,
} from "@t3tools/client-runtime/cluster";
import {
  AuthAccessReadScope,
  type AuthMcpClientAccess,
  type ClusterId,
  type ClusterInfo,
  type ClusterInviteCreated,
  type ClusterInviteInfo,
  type ClusterMemberInfo,
  type ClusterServerRole,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, Var, plural, part } from "gt-react-native";
import { type ReactNode, useCallback, useState } from "react";
import { AppState, Pressable, ScrollView, Share, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { QrCodeView } from "../../components/ui/QrCodeView";
import { Sheet } from "../../components/ui/Sheet";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentClusters } from "../../state/environmentClusters";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { LINK_ACCESS_CHOICES } from "../threads/LinkRequestCard";
import { useCommandFailure } from "./ClustersSection";
import { ConnectionFormField } from "./ConnectionFormField";

type OpenSheet =
  | { readonly kind: "join" }
  | { readonly kind: "invite"; readonly cluster: ClusterInfo }
  | { readonly kind: "share"; readonly cluster: ClusterInfo }
  | { readonly kind: "offering"; readonly cluster: ClusterId };

const formatTime = (time: DateTime.Utc) =>
  new Date(DateTime.toEpochMillis(time)).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** The trust clusters `environmentId` is a member of, and what it does in them. */
export function EnvironmentClustersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId, environmentLabel } = props;
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const config = useEnvironmentServerConfig(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const supported = canRead && config?.environment.capabilities.clusters === true;
  const listAtom = supported ? environmentClusters.list({ environmentId, input: {} }) : null;
  const clusters = useEnvironmentQuery(listAtom);
  // Members join and leave from other machines, which nothing pushes here, so showing the screen
  // and bringing the app back ask again.
  useFocusEffect(
    useCallback(() => {
      if (listAtom === null) return;
      const askAgain = () => {
        if (!appAtomRegistry.get(listAtom).waiting) appAtomRegistry.refresh(listAtom);
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [listAtom]),
  );
  const canManage = useAtomValue(environmentClusters.create.permissionAtom(environmentId));
  const create = useAtomCommand(environmentClusters.create, { reportFailure: false });
  const sync = useAtomCommand(environmentClusters.sync, { reportFailure: false });
  const [busy, setBusy] = useState<"create" | "sync" | null>(null);
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  if (!supported) return null;

  const createCluster = async (name: string) => {
    if (name.trim() === "") return;
    setBusy("create");
    const description = commandFailure(
      await create({ environmentId, input: { name: name.trim() } }),
    );
    setBusy(null);
    if (description !== null) Dialog.alert(gt`Could not create the cluster`, description);
  };
  const syncNow = async () => {
    setBusy("sync");
    const description = commandFailure(await sync({ environmentId, input: {} }));
    setBusy(null);
    if (description !== null) {
      Dialog.alert(
        gt`Could not sync the clusters of ${{ environment: environmentLabel }}`,
        description,
      );
    }
  };
  const all = clusters.data?.clusters ?? [];
  const offering =
    sheet?.kind === "offering" ? all.find((cluster) => cluster.cluster === sheet.cluster) : null;

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Clusters · ${{ environment: environmentLabel }}`}>
        {clusters.error ? (
          <RowText tone="danger">{clusters.error}</RowText>
        ) : !clusters.data ? (
          <RowText>
            <T>Loading clusters…</T>
          </RowText>
        ) : all.length === 0 ? (
          <RowText>
            <T>
              Create a cluster to group this environment with your other machines and devices, or
              join one with an invitation.
            </T>
          </RowText>
        ) : (
          all.map((cluster, index) => (
            <ClusterRows
              key={cluster.cluster}
              separated={index > 0}
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              cluster={cluster}
              canManage={canManage}
              onOpen={setSheet}
            />
          ))
        )}
        {canManage && clusters.data ? (
          <View className="flex-row flex-wrap gap-2 border-t border-border-subtle p-4">
            <Button
              label={gt`Create cluster`}
              icon="plus"
              size="compact"
              loading={busy === "create"}
              disabled={busy !== null}
              onPress={() =>
                void Dialog.prompt({
                  title: gt`Create a cluster on ${{ environment: environmentLabel }}`,
                  message: gt`It becomes the first member and may invite the others. Name the cluster.`,
                  initialValue: "",
                  confirmText: gt({ context: "verb, creates a cluster" })`Create`,
                  onConfirm: (name) => void createCluster(name),
                })
              }
            />
            <Button
              label={gt`Join a cluster`}
              size="compact"
              disabled={busy !== null}
              onPress={() => setSheet({ kind: "join" })}
            />
            {all.length > 0 ? (
              <Button
                label={gt`Sync now`}
                size="compact"
                loading={busy === "sync"}
                disabled={busy !== null}
                onPress={() => void syncNow()}
              />
            ) : null}
          </View>
        ) : null}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {gt`${{ environment: environmentLabel }} is the member here, not this app. Members' agents can work on it, and its agents can work on the other machines.`}
        {clusters.data && !canManage
          ? ` ${gt`This connection can see this environment's clusters but may not change who has access to it.`}`
          : null}
      </Text>
      {sheet?.kind === "join" ? (
        <JoinSheet
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onClose={() => setSheet(null)}
        />
      ) : sheet?.kind === "invite" ? (
        <InviteSheet
          environmentId={environmentId}
          cluster={sheet.cluster}
          onClose={() => setSheet(null)}
        />
      ) : sheet?.kind === "share" ? (
        <ShareSheet
          environmentId={environmentId}
          cluster={sheet.cluster}
          onClose={() => setSheet(null)}
        />
      ) : offering ? (
        <OfferingSheet
          // Another client's change replaces the draft rather than being saved over.
          key={(offering.urls ?? []).join("\n")}
          environmentId={environmentId}
          cluster={offering}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </View>
  );
}

function RowText(props: { readonly tone?: "danger"; readonly children: ReactNode }) {
  return (
    <View className="p-4">
      <Text
        selectable={props.tone === "danger"}
        className={
          props.tone === "danger"
            ? "text-sm text-danger-foreground"
            : "text-sm text-foreground-muted"
        }
      >
        {props.children}
      </Text>
    </View>
  );
}

function Note(props: { readonly children: ReactNode }) {
  return <Text className="text-xs text-foreground-muted">{props.children}</Text>;
}

function GroupHeading(props: { readonly children: string }) {
  return <Text className="text-xs font-t3-bold text-foreground">{props.children}</Text>;
}

function ClusterRows(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly cluster: ClusterInfo;
  readonly canManage: boolean;
  readonly separated: boolean;
  readonly onOpen: (sheet: OpenSheet) => void;
}) {
  const { environmentId, cluster, canManage } = props;
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const leave = useAtomCommand(environmentClusters.leave, { reportFailure: false });
  const unshare = useAtomCommand(environmentClusters.unshare, { reportFailure: false });
  const removeMember = useAtomCommand(environmentClusters.removeMember, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const member = cluster.standing === "member";
  // Admitting is the cluster's permission; changing access here is the connection's.
  const canAdmit = canManage && member && cluster.canAdmit;
  const names = { name: cluster.name, environment: props.environmentLabel };

  const run = async (
    title: string,
    action: () => Promise<Parameters<typeof commandFailure>[0]>,
  ) => {
    setBusy(true);
    const description = commandFailure(await action());
    setBusy(false);
    if (description !== null) Dialog.alert(title, description);
  };
  const confirmLeave = () =>
    void Dialog.confirm({
      title: member
        ? gt`Take ${{ environment: names.environment }} out of ${{ name: names.name }}?`
        : gt`Remove ${{ name: names.name }} from ${{ environment: names.environment }}?`,
      ...(member
        ? {
            message: gt`Members lose their access to it and it loses its access to them. The members it invited stay.`,
          }
        : {}),
      confirmText: member
        ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
        : gt({ context: "verb, clears a cluster the environment was removed from" })`Remove`,
      destructive: true,
      onConfirm: () =>
        void run(gt`Could not leave ${{ name: names.name }}`, () =>
          leave({ environmentId, input: { cluster: cluster.cluster } }),
        ),
    });
  const confirmUnshare = (other: ClusterInfo["sharedWith"][number]) =>
    void Dialog.confirm({
      title: gt`Stop sharing ${{ name: names.name }} with ${{ other: other.name }}?`,
      message: gt`Members of ${{ other: other.name }} lose their access to the machines in ${{ name: names.name }}.`,
      confirmText: gt`Stop sharing`,
      destructive: true,
      onConfirm: () =>
        void run(gt`Could not stop sharing with ${{ other: other.name }}`, () =>
          unshare({ environmentId, input: { cluster: cluster.cluster, with: other.cluster } }),
        ),
    });
  const confirmRemove = (target: ClusterMemberInfo) => {
    const remove = (distrust: boolean) =>
      void run(gt`Could not remove ${{ label: target.label }}`, () =>
        removeMember({
          environmentId,
          input: { cluster: cluster.cluster, member: target.key, distrust },
        }),
      );
    Dialog.alert(
      gt`Remove ${{ label: target.label }} from ${{ name: names.name }}?`,
      gt`Every member ends its access as it hears of it. For a machine or device that was lost or broken into, also remove everyone it invited.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt({ context: "verb, removes a member from a cluster" })`Remove`,
          style: "destructive",
          onPress: () => remove(false),
        },
        {
          text: gt`Also remove everyone it invited`,
          style: "destructive",
          onPress: () => remove(true),
        },
      ],
    );
  };

  return (
    <View className={props.separated ? "border-t border-border-subtle" : undefined}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={cluster.name}
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-3 p-4 active:opacity-70"
        onPress={() => setOpen((value) => !value)}
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-t3-bold text-foreground" numberOfLines={1}>
            {cluster.name}
          </Text>
          <Text
            className={member ? "text-xs text-foreground-muted" : "text-xs text-danger-foreground"}
          >
            {!member
              ? gt`This environment was removed from this cluster.`
              : `${gt`${plural(
                  { count: cluster.members.length },
                  {
                    one: part`${{ count: cluster.members.length }} member`,
                    other: part`${{ count: cluster.members.length }} members`,
                  },
                )}`}${
                  !clusterHasOtherMachines(cluster)
                    ? ""
                    : cluster.lastSyncedAt === undefined
                      ? ` · ${gt`Not synced yet`}`
                      : ` · ${gt`Last synced ${{ time: formatTime(cluster.lastSyncedAt) }}`}`
                }`}
          </Text>
        </View>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {open ? (
        <View className="gap-4 px-4 pb-4">
          <ClusterNotes cluster={cluster} canManage={canManage} />
          <View className="gap-2.5">
            <GroupHeading>
              {gt({ context: "heading, the members of a cluster" })`Members`}
            </GroupHeading>
            {cluster.members.map((each) => (
              <View key={each.key} className="flex-row items-start gap-3">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm text-foreground">
                    {each.self ? gt`${{ label: each.label }} (this environment)` : each.label}
                  </Text>
                  <Note>{clusterMemberWords(each, m).join(" · ")}</Note>
                  {each.urls.length > 0 ? <Note>{each.urls.join(", ")}</Note> : null}
                </View>
                {canAdmit && !each.self ? (
                  <Button
                    label={gt({ context: "verb, removes a member from a cluster" })`Remove`}
                    accessibilityLabel={gt`Remove ${{ label: each.label }}`}
                    size="compact"
                    tone="danger"
                    disabled={busy}
                    onPress={() => confirmRemove(each)}
                  />
                ) : null}
              </View>
            ))}
          </View>
          {member ? (
            <OpenInvitations environmentId={environmentId} cluster={cluster} canRevoke={canAdmit} />
          ) : null}
          {cluster.sharedWith.length > 0 ? (
            <View className="gap-2.5">
              <GroupHeading>{gt`Shared with`}</GroupHeading>
              {cluster.sharedWith.map((other) => (
                <View key={other.cluster} className="flex-row items-center gap-3">
                  <Text className="min-w-0 flex-1 text-sm text-foreground">{other.name}</Text>
                  {canAdmit ? (
                    <Button
                      label={gt`Stop sharing`}
                      size="compact"
                      tone="danger"
                      disabled={busy}
                      onPress={() => confirmUnshare(other)}
                    />
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
          {member ? (
            <View className="gap-1">
              <GroupHeading>{gt`What this environment offers`}</GroupHeading>
              <Note>
                {gt`What members' agents may do here: ${{
                  access: accessLabel(cluster.offer, m),
                }}`}
              </Note>
              <Note>
                {cluster.urls === undefined ? (
                  <T>
                    The environment announces the addresses its server finds, preferring its
                    Tailscale HTTPS name.
                  </T>
                ) : (
                  gt`Addresses members reach it at: ${{ addresses: cluster.urls.join(", ") }}`
                )}
              </Note>
            </View>
          ) : null}
          {canManage ? (
            <View className="flex-row flex-wrap gap-2">
              {canAdmit ? (
                <>
                  <Button
                    label={gt({ context: "verb, invites a member to a cluster" })`Invite`}
                    icon="plus"
                    size="compact"
                    tone="primary"
                    disabled={busy}
                    onPress={() => props.onOpen({ kind: "invite", cluster })}
                  />
                  <Button
                    label={gt`Share with another cluster`}
                    size="compact"
                    disabled={busy}
                    onPress={() => props.onOpen({ kind: "share", cluster })}
                  />
                </>
              ) : null}
              {member && !cluster.managed ? (
                <Button
                  label={gt`Change what it offers`}
                  size="compact"
                  disabled={busy}
                  onPress={() => props.onOpen({ kind: "offering", cluster: cluster.cluster })}
                />
              ) : null}
              <Button
                label={
                  member
                    ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
                    : gt({
                        context: "verb, clears a cluster the environment was removed from",
                      })`Remove`
                }
                size="compact"
                tone="danger"
                loading={busy}
                disabled={cluster.managed}
                onPress={confirmLeave}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const accessLabel = (access: AuthMcpClientAccess, m: ReturnType<typeof useMessages>) => {
  const label = LINK_ACCESS_CHOICES.find((choice) => choice.access === access)?.label;
  return label === undefined ? access : m(label);
};

/** Why some of a cluster's actions are missing, one line each. */
function ClusterNotes(props: { readonly cluster: ClusterInfo; readonly canManage: boolean }) {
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

function OpenInvitations(props: {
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
        <Text className="text-xs text-danger-foreground">{invites.error}</Text>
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
                {clusterMemberWords({ ...invite, kind: invite.kind ?? "server" }, m).join(" · ")}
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

function JoinSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  // The failure cause holds the request, and with it the invitation; keep it out of the console.
  const join = useAtomCommand(environmentClusters.join, {
    reportFailure: false,
    reportDefect: false,
  });
  const [invite, setInvite] = useState("");
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await join({
      environmentId: props.environmentId,
      input: { invite: invite.trim(), role },
    });
    setBusy(false);
    if (result._tag === "Success") props.onClose();
    else setError(commandFailure(result));
  };
  return (
    <SheetBody
      title={gt`Join ${{ environment: props.environmentLabel }} to a cluster`}
      busy={busy}
      onClose={props.onClose}
    >
      <SheetText>
        <T>
          This joins <Var>{props.environmentLabel}</Var>, not this app. To connect this app to a
          cluster's machines, use Join a cluster under Clusters · This device.
        </T>
      </SheetText>
      <InvitationField value={invite} disabled={busy} onChange={setInvite} />
      <RoleChoices value={role} disabled={busy} onChange={setRole} />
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

function ShareSheet(props: {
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
        {gt`Paste an invitation the other cluster made for a cluster, with Invite → Another cluster there.`}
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

/** What this environment offers the cluster's members, and the addresses it announces. */
function OfferingSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly onClose: () => void;
}) {
  const { environmentId, cluster } = props;
  const gt = useGT();
  const m = useMessages();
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
      <SettingsSection title={gt`What members' agents may do here`}>
        {LINK_ACCESS_CHOICES.map((choice, index) => (
          <ListChoiceRow
            key={choice.access}
            label={m(choice.label)}
            description={m(choice.description)}
            selected={choice.access === cluster.offer}
            separated={index > 0}
            disabled={busy}
            onPress={() => {
              if (choice.access !== cluster.offer) void run({ offer: choice.access });
            }}
          />
        ))}
      </SettingsSection>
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

function InviteSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly onClose: () => void;
}) {
  const { environmentId, cluster } = props;
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  // The answer is a credential; keep it out of the console.
  const invite = useAtomCommand(environmentClusters.invite, {
    reportFailure: false,
    reportDefect: false,
  });
  const [target, setTarget] = useState<ClusterInviteTarget>("server");
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [admit, setAdmit] = useState(false);
  const [reusable, setReusable] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState(defaultClusterInviteTtlSeconds("server"));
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
  return (
    <SheetBody title={gt`Invite to ${{ name: cluster.name }}`} busy={busy} onClose={props.onClose}>
      <SheetText>
        <T>
          Nothing joins by being added here. The invited machine or device redeems the invitation
          itself, while this environment's server is running.
        </T>
      </SheetText>
      <SettingsSection title={gt`Who it is for`}>
        {CLUSTER_INVITE_TARGET_CHOICES.map((choice, index) => (
          <ListChoiceRow
            key={choice.target}
            label={m(choice.label)}
            description={m(choice.description)}
            selected={choice.target === target}
            separated={index > 0}
            disabled={busy}
            onPress={() => {
              setTarget(choice.target);
              setTtlSeconds(defaultClusterInviteTtlSeconds(choice.target));
            }}
          />
        ))}
      </SettingsSection>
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

/** The one time an invitation's code is shown: it is not kept, so it cannot be shown again. */
function CreatedInvitation(props: {
  readonly target: ClusterInviteTarget;
  readonly invite: ClusterInviteCreated;
  readonly onClose: () => void;
}) {
  const { invite, target } = props;
  const gt = useGT();
  const m = useMessages();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await tryCopyTextWithHaptic(invite.token, { target: "cluster invitation" })) {
      setCopied(true);
    } else {
      Dialog.alert(gt`Could not copy the invitation`, gt`Select it and copy it.`);
    }
  };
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
      <View className="rounded-[14px] bg-grouped-card p-4">
        <Text selectable className="font-mono text-xs text-foreground">
          {invite.token}
        </Text>
      </View>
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
            <T>Scan it with the device's camera to copy the invitation there.</T>
          </SheetText>
        </View>
      ) : null}
      <SheetText>{clusterInviteInstructions(target, m)}</SheetText>
      <Button
        label={copied ? gt`Copied` : gt`Copy invitation`}
        tone="primary"
        onPress={() => void copy()}
        fullWidth
      />
      <Button
        label={gt({ context: "verb, opens the system share sheet" })`Share`}
        onPress={share}
        fullWidth
      />
      <Button label={gt`Done`} onPress={props.onClose} fullWidth />
    </>
  );
}
