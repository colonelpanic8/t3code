import { useAtomValue } from "@effect/atom-react";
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
  AuthMcpClientAccess,
  type ClusterInfo,
  type ClusterInviteCreated,
  type ClusterInviteInfo,
  type ClusterMemberInfo,
  type ClusterServerRole,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { CheckIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentClusters } from "~/state/environmentClusters";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useClientSettings } from "../../hooks/useSettings";
import { textDirection } from "../../textDirection";
import { accessConfig } from "../auth/ConnectAgentSurface";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useCommandFailure } from "./ClustersSettings";
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

// The server's refusal is advice the user acts on, so it is shown whole.
const failureToast = (title: string, description: string | null) => {
  if (description === null) return;
  toastManager.add(
    stackedThreadToast({ type: "error", title, description, data: { fullDescription: true } }),
  );
};

const useFormatTime = () => {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (time: DateTime.Utc) => formatAccessTimestamp(DateTime.formatIso(time), timestampFormat);
};

/** The trust clusters `environmentId` is a member of, and what it does in them. */
export function EnvironmentClustersSettings({
  environmentId,
  environmentLabel,
  isSearchTarget,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isSearchTarget: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const commandFailure = useCommandFailure();
  const clusters = useEnvironmentQuery(
    environmentClusters.list({ environmentId, input: {} }),
    useMessages(),
  );
  // Members join and leave from other machines, which nothing pushes here, so showing the panel
  // asks again.
  useLiveRefresh(
    () => {
      if (!clusters.isPending) clusters.refresh();
    },
    { key: `environment-clusters:${environmentId}`, intervalMs: null, refreshOnShow: true },
  );
  const canManage = useAtomValue(environmentClusters.create.permissionAtom(environmentId));
  const sync = useAtomCommand(environmentClusters.sync, { reportFailure: false });
  const [syncing, setSyncing] = useState(false);
  const syncNow = async () => {
    setSyncing(true);
    const result = await sync({ environmentId, input: {} });
    setSyncing(false);
    failureToast(
      gt`Could not sync the clusters of ${{ environment: environmentLabel }}`,
      commandFailure(result),
    );
  };
  const hasClusters = (clusters.data?.clusters.length ?? 0) > 0;
  return (
    <SettingsSection
      {...(isSearchTarget ? { id: searchableSetting("environment-clusters").id } : {})}
      title={gt`Clusters · ${{ environment: environmentLabel }}`}
      description={gt`${{ environment: environmentLabel }} is the member here, not this app. Members' agents can work on it, and its agents can work on the other machines.`}
      headerAction={
        canManage ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasClusters ? (
              <Button size="xs" variant="outline" disabled={syncing} onClick={() => void syncNow()}>
                {syncing ? gt`Syncing…` : gt`Sync now`}
              </Button>
            ) : null}
            <JoinEnvironmentClusterAction
              environmentId={environmentId}
              environmentLabel={environmentLabel}
            />
            <CreateClusterAction
              environmentId={environmentId}
              environmentLabel={environmentLabel}
            />
          </div>
        ) : null
      }
    >
      {clusters.error ? (
        <SettingsRow title={gt`Could not load clusters`} description={clusters.error} />
      ) : !clusters.data ? (
        <SettingsRow title={gt`Loading clusters…`} role="status" />
      ) : !hasClusters ? (
        <SettingsRow
          title={gt`No clusters`}
          description={gt`Create a cluster to group this environment with your other machines and devices, or join one with an invitation.`}
        />
      ) : (
        clusters.data.clusters.map((cluster) => (
          <ClusterItem
            key={cluster.cluster}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            cluster={cluster}
            canManage={canManage}
          />
        ))
      )}
      {clusters.data && !canManage ? (
        <SettingsRow
          title={gt`View only`}
          description={gt`This connection can see this environment's clusters but may not change who has access to it.`}
        />
      ) : null}
    </SettingsSection>
  );
}

function ClusterItem({
  environmentId,
  environmentLabel,
  cluster,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly cluster: ClusterInfo;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const formatTime = useFormatTime();
  const commandFailure = useCommandFailure();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<ClusterMemberInfo | null>(null);
  const leave = useAtomCommand(environmentClusters.leave, { reportFailure: false });
  const unshare = useAtomCommand(environmentClusters.unshare, { reportFailure: false });
  const member = cluster.standing === "member";
  const hasPeers = clusterHasOtherMachines(cluster);
  // Admitting is the cluster's permission; changing access here is the connection's.
  const canAdmit = canManage && member && cluster.canAdmit;
  const names = { name: cluster.name, environment: environmentLabel };

  const leaveCluster = async () => {
    const confirmed = await (requestConfirmDialog(
      member
        ? gt`Take ${{ environment: names.environment }} out of ${{ name: names.name }}? Members lose their access to it and it loses its access to them. The members it invited stay.`
        : gt`Remove ${{ name: names.name }} from ${{ environment: names.environment }}?`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await leave({ environmentId, input: { cluster: cluster.cluster } });
    setBusy(false);
    failureToast(gt`Could not leave ${{ name: names.name }}`, commandFailure(result));
  };
  const stopSharing = async (other: ClusterInfo["sharedWith"][number]) => {
    const confirmed = await (requestConfirmDialog(
      gt`Stop sharing ${{ name: names.name }} with ${{ other: other.name }}? Members of ${{ other: other.name }} lose their access to the machines in ${{ name: names.name }}.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await unshare({
      environmentId,
      input: { cluster: cluster.cluster, with: other.cluster },
    });
    setBusy(false);
    failureToast(gt`Could not stop sharing with ${{ other: other.name }}`, commandFailure(result));
  };

  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="flex min-h-5 items-center">
            <ChevronRightIcon
              aria-hidden
              className={
                open
                  ? "size-3.5 rotate-90 text-muted-foreground transition-transform"
                  : "size-3.5 text-muted-foreground transition-transform"
              }
            />
          </span>
          <span className="min-w-0 flex-1 space-y-1">
            <span
              className="block text-sm font-medium text-foreground"
              dir={textDirection(cluster.name)}
            >
              {cluster.name}
            </span>
            <span
              className={
                member ? "block text-xs text-muted-foreground" : "block text-xs text-destructive"
              }
            >
              {member
                ? gt`${plural(
                    { count: cluster.members.length },
                    {
                      one: part`${{ count: cluster.members.length }} member`,
                      other: part`${{ count: cluster.members.length }} members`,
                    },
                  )}`
                : gt`This environment was removed from this cluster.`}
              {!member || !hasPeers ? null : " · "}
              {!member || !hasPeers
                ? null
                : cluster.lastSyncedAt === undefined
                  ? gt`Not synced yet`
                  : gt`Last synced ${{ time: formatTime(cluster.lastSyncedAt) }}`}
            </span>
          </span>
        </button>
        {canAdmit ? (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            <InviteAction environmentId={environmentId} cluster={cluster} />
          </div>
        ) : null}
      </div>
      {open ? (
        <div id={panelId} className="mt-3 space-y-4 ps-5">
          <ClusterNotes cluster={cluster} canManage={canManage} />
          <ClusterGroup title={gt({ context: "heading, the members of a cluster" })`Members`}>
            <ul className="space-y-2.5">
              {cluster.members.map((each) => (
                <MemberItem
                  key={each.key}
                  member={each}
                  {...(canAdmit && !each.self ? { onRemove: () => setRemoving(each) } : {})}
                />
              ))}
            </ul>
          </ClusterGroup>
          {member ? (
            <OpenInvitations environmentId={environmentId} cluster={cluster} canRevoke={canAdmit} />
          ) : null}
          {cluster.sharedWith.length > 0 || canAdmit ? (
            <ClusterGroup
              title={gt`Shared with`}
              action={
                canAdmit ? <ShareAction environmentId={environmentId} cluster={cluster} /> : null
              }
            >
              {cluster.sharedWith.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    Not shared. Sharing lets another cluster's members in to every machine in this
                    one, and gives this cluster no access to theirs.
                  </T>
                </p>
              ) : (
                <ul className="space-y-2">
                  {cluster.sharedWith.map((other) => (
                    <li key={other.cluster} className="flex items-center justify-between gap-3">
                      <span
                        className="min-w-0 text-sm text-foreground"
                        dir={textDirection(other.name)}
                      >
                        {other.name}
                      </span>
                      {canAdmit ? (
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void stopSharing(other)}
                        >
                          <T>Stop sharing</T>
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </ClusterGroup>
          ) : null}
          {member ? (
            <ClusterOffering
              // Another client's change replaces the draft rather than being saved over.
              key={`${cluster.offer}\n${(cluster.urls ?? []).join("\n")}`}
              environmentId={environmentId}
              cluster={cluster}
              canManage={canManage}
            />
          ) : null}
          {canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={busy || cluster.managed}
                onClick={() => void leaveCluster()}
              >
                {member
                  ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
                  : gt({
                      context: "verb, clears a cluster the environment was removed from",
                    })`Remove`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <RemoveMemberDialog
        environmentId={environmentId}
        cluster={cluster}
        member={removing}
        onClose={() => setRemoving(null)}
      />
    </div>
  );
}

/** Why some of a cluster's actions are missing, one line each. */
function ClusterNotes({
  cluster,
  canManage,
}: {
  readonly cluster: ClusterInfo;
  readonly canManage: boolean;
}) {
  const sharedIn = cluster.sharedFrom !== undefined;
  const cannotAdmit = cluster.standing === "member" && canManage && !cluster.canAdmit;
  if (!sharedIn && !cluster.managed && !cannotAdmit && !cluster.holdsCreatingKey) return null;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      {cluster.holdsCreatingKey ? (
        <li>
          <T>This environment created the cluster.</T>
        </li>
      ) : null}
      {sharedIn ? (
        <li>
          <T>
            This environment is here because a cluster it is in is shared with this one. It lets
            this cluster's members in and reaches none of them.
          </T>
        </li>
      ) : null}
      {cluster.managed ? (
        <li>
          <T>
            This membership is set in the environment's clusters file. Change what it offers, or
            leave, by editing that file.
          </T>
        </li>
      ) : null}
      {cannotAdmit ? (
        <li>
          <T>
            This environment may not invite or remove members, or share this cluster. A member that
            may can do it.
          </T>
        </li>
      ) : null}
    </ul>
  );
}

function ClusterGroup({
  title,
  action,
  children,
}: {
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h4 className="text-xs font-medium text-foreground">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

function MemberItem({
  member,
  onRemove,
}: {
  readonly member: ClusterMemberInfo;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <li className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm text-foreground" dir={textDirection(member.label)}>
            {member.label}
          </span>
          {member.self ? (
            <Badge variant="info" size="sm">
              <T>This environment</T>
            </Badge>
          ) : null}
          {clusterMemberWords(member, m).map((word) => (
            <Badge key={word} variant="outline" size="sm">
              {word}
            </Badge>
          ))}
        </div>
        {member.urls.length > 0 ? (
          <p className="truncate text-xs text-muted-foreground/80">{member.urls.join(", ")}</p>
        ) : null}
      </div>
      {onRemove ? (
        <Button
          size="xs"
          variant="destructive-outline"
          aria-label={gt`Remove ${{ label: member.label }}`}
          onClick={onRemove}
        >
          {gt({ context: "verb, removes a member from a cluster" })`Remove`}
        </Button>
      ) : null}
    </li>
  );
}

function RemoveMemberDialog({
  environmentId,
  cluster,
  member,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly member: ClusterMemberInfo | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const removeMember = useAtomCommand(environmentClusters.removeMember, { reportFailure: false });
  const [distrust, setDistrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setDistrust(false);
    onClose();
  };
  const remove = async () => {
    if (member === null) return;
    setBusy(true);
    const result = await removeMember({
      environmentId,
      input: { cluster: cluster.cluster, member: member.key, distrust },
    });
    setBusy(false);
    failureToast(gt`Could not remove ${{ label: member.label }}`, commandFailure(result));
    if (result._tag === "Success") close();
  };
  return (
    <AlertDialog
      open={member !== null}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {gt`Remove ${{ label: member?.label ?? "" }} from ${{ name: cluster.name }}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Every member ends its access as it hears of it. A machine that is off hears when it
              next starts.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="px-6 pb-4">
          <CheckRow
            checked={distrust}
            disabled={busy}
            onChange={setDistrust}
            title={gt`Also remove everyone it invited`}
            description={gt`For a machine or device that was lost or broken into.`}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
            {busy
              ? gt`Removing…`
              : gt({ context: "verb, removes a member from a cluster" })`Remove`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function OpenInvitations({
  environmentId,
  cluster,
  canRevoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly canRevoke: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useFormatTime();
  const commandFailure = useCommandFailure();
  const invites = useEnvironmentQuery(
    environmentClusters.invites({ environmentId, input: { cluster: cluster.cluster } }),
    m,
  );
  const revoke = useAtomCommand(environmentClusters.revokeInvite, { reportFailure: false });
  const [revoking, setRevoking] = useState<string | null>(null);
  const revokeInvite = async (invite: ClusterInviteInfo) => {
    const confirmed = await (requestConfirmDialog(
      gt`End this invitation? Nobody else can join with it. Members it already let in stay.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setRevoking(invite.inviteId);
    const result = await revoke({
      environmentId,
      input: { inviteId: invite.inviteId, cluster: cluster.cluster },
    });
    setRevoking(null);
    failureToast(gt`Could not end the invitation`, commandFailure(result));
  };
  return (
    <ClusterGroup title={gt`Open invitations`}>
      {invites.error ? (
        <p className="text-xs text-destructive">{invites.error}</p>
      ) : !invites.data ? (
        <p className="text-xs text-muted-foreground" role="status">
          <T>Loading invitations…</T>
        </p>
      ) : invites.data.invites.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>None. An invitation's code is shown once, when it is made.</T>
        </p>
      ) : (
        <ul className="space-y-2.5">
          {invites.data.invites.map((invite) => (
            <li
              key={invite.inviteId}
              className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {clusterMemberWords({ ...invite, kind: invite.kind ?? "server" }, m).map(
                    (word) => (
                      <Badge key={word} variant="outline" size="sm">
                        {word}
                      </Badge>
                    ),
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {clusterInviteUseText(invite, formatTime(invite.expiresAt), m)}
                </p>
              </div>
              {canRevoke ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={revoking !== null}
                  onClick={() => void revokeInvite(invite)}
                >
                  {revoking === invite.inviteId
                    ? gt`Ending…`
                    : gt({ context: "verb, ends an open invitation" })`Revoke`}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </ClusterGroup>
  );
}

interface Choice<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
}

/** A labelled select whose picked option explains itself underneath. */
function ChoiceSelect<Value extends string>({
  label,
  value,
  choices,
  onChange,
  disabled = false,
}: {
  readonly label: string;
  readonly value: Value;
  readonly choices: ReadonlyArray<Choice<Value>>;
  readonly onChange: (value: Value) => void;
  readonly disabled?: boolean;
}) {
  const labelId = useId();
  const selected = choices.find((choice) => choice.value === value);
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium text-foreground">
        {label}
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next as Value);
        }}
      >
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue>{selected?.label ?? value}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value} hideIndicator>
              <span className="grid min-w-0 gap-0.5 py-0.5">
                <span className="font-medium text-foreground">{choice.label}</span>
                {choice.description === undefined ? null : (
                  <span className="text-xs leading-4 text-muted-foreground">
                    {choice.description}
                  </span>
                )}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {selected?.description === undefined ? null : (
        <p className="text-xs text-muted-foreground">{selected.description}</p>
      )}
    </div>
  );
}

const useAccessChoices = (): ReadonlyArray<Choice<AuthMcpClientAccess>> => {
  const m = useMessages();
  return AuthMcpClientAccess.literals.map((access) => ({
    value: access,
    label: m(accessConfig[access].label),
    description: m(accessConfig[access].description),
  }));
};

const useRoleChoices = (): ReadonlyArray<Choice<ClusterServerRole>> => {
  const m = useMessages();
  return CLUSTER_SERVER_ROLE_CHOICES.map((choice) => ({
    value: choice.role,
    label: m(choice.label),
    description: m(choice.description),
  }));
};

/** What this environment offers the cluster's members, and the addresses it announces. */
function ClusterOffering({
  environmentId,
  cluster,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const accessChoices = useAccessChoices();
  const configure = useAtomCommand(environmentClusters.configure, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [addresses, setAddresses] = useState((cluster.urls ?? []).join("\n"));
  const disabled = busy || !canManage || cluster.managed;
  const typed = parseClusterAddresses(addresses);
  const saved = cluster.urls ?? [];
  const addressesChanged = typed.join("\n") !== saved.join("\n");

  const run = async (
    input: Omit<Parameters<typeof configure>[0]["input"], "cluster">,
    title: string,
  ) => {
    setBusy(true);
    const result = await configure({
      environmentId,
      input: { cluster: cluster.cluster, ...input },
    });
    setBusy(false);
    failureToast(title, commandFailure(result));
  };
  const addressesId = useId();
  return (
    <ClusterGroup title={gt`What this environment offers`}>
      <div className="space-y-4">
        <ChoiceSelect
          label={gt`What members' agents may do here`}
          value={cluster.offer}
          choices={accessChoices}
          disabled={disabled}
          onChange={(offer) => void run({ offer }, gt`Could not change what members may do here`)}
        />
        <div className="space-y-1.5">
          <label htmlFor={addressesId} className="block text-xs font-medium text-foreground">
            <T>Addresses members reach it at</T>
          </label>
          <Textarea
            id={addressesId}
            value={addresses}
            rows={2}
            disabled={disabled}
            spellCheck={false}
            placeholder={gt`Automatic. Enter one address per line to announce only those.`}
            onChange={(event) => setAddresses(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {cluster.urls === undefined ? (
              <T>
                The environment announces the addresses its server finds, preferring its Tailscale
                HTTPS name.
              </T>
            ) : (
              <T>Only these addresses are announced, in place of the ones the server finds.</T>
            )}
          </p>
          {canManage && !cluster.managed ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !addressesChanged || typed.length === 0}
                onClick={() =>
                  void run({ urls: [...typed] }, gt`Could not change the announced addresses`)
                }
              >
                <T>Save addresses</T>
              </Button>
              {cluster.urls === undefined ? null : (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run({ urls: null }, gt`Could not change the announced addresses`)
                  }
                >
                  <T>Reset to automatic</T>
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </ClusterGroup>
  );
}

interface FormPopupProps {
  readonly busy: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly error: string | null;
  readonly submitLabel: string;
  readonly canSubmit: boolean;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

function FormDialogPopup({
  busy,
  title,
  description,
  error,
  submitLabel,
  canSubmit,
  onSubmit,
  children,
}: FormPopupProps) {
  const formId = useId();
  return (
    <DialogPopup className="max-w-md">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="space-y-4"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !busy) onSubmit();
          }}
        >
          {children}
          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        <DialogClose disabled={busy} render={<Button variant="outline" type="button" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button form={formId} type="submit" disabled={busy || !canSubmit}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

function FormDialog({
  open,
  onOpenChange,
  trigger,
  ...popup
}: FormPopupProps & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!popup.busy) onOpenChange(next);
      }}
    >
      {trigger}
      <FormDialogPopup {...popup} />
    </Dialog>
  );
}

function CreateClusterAction({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const accessChoices = useAccessChoices();
  const create = useAtomCommand(environmentClusters.create, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [offer, setOffer] = useState<AuthMcpClientAccess>("full-access");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await create({ environmentId, input: { name: name.trim(), offer } });
    setBusy(false);
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    setName("");
    setOffer("full-access");
    setOpen(false);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
      busy={busy}
      trigger={
        <DialogTrigger
          render={
            <Button size="xs" variant="default">
              <PlusIcon className="size-3" />
              {gt`Create cluster`}
            </Button>
          }
        />
      }
      title={gt`Create a cluster on ${{ environment: environmentLabel }}`}
      description={
        <T>
          <Var>{environmentLabel}</Var> becomes its first member and may invite the others. Each
          machine and device joins with an invitation made here.
        </T>
      }
      error={error}
      submitLabel={busy ? gt`Creating…` : gt({ context: "verb, creates a cluster" })`Create`}
      canSubmit={name.trim() !== ""}
      onSubmit={() => void submit()}
    >
      <label className="block space-y-1.5">
        <span className="block text-xs font-medium text-foreground">
          <T context="the name of a cluster">Name</T>
        </span>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="personal"
          maxLength={120}
          disabled={busy}
          autoFocus
          nativeInput
        />
      </label>
      <ChoiceSelect
        label={gt`What members' agents may do here`}
        value={offer}
        choices={accessChoices}
        disabled={busy}
        onChange={setOffer}
      />
    </FormDialog>
  );
}

function InvitationField({
  value,
  onChange,
  disabled,
  hint,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
  readonly hint: ReactNode;
}) {
  const gt = useGT();
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-foreground">
        <T>Invitation</T>
      </span>
      <Input
        data-broadcast-field
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={gt`Paste the invitation code`}
        disabled={disabled}
        autoFocus
        nativeInput
        spellCheck={false}
      />
      <span className="block text-xs text-muted-foreground">{hint}</span>
    </label>
  );
}

function JoinEnvironmentClusterAction({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const roleChoices = useRoleChoices();
  // The failure cause holds the request, and with it the invitation; keep it out of the console.
  const join = useAtomCommand(environmentClusters.join, {
    reportFailure: false,
    reportDefect: false,
  });
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState("");
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await join({ environmentId, input: { invite: invite.trim(), role } });
    setBusy(false);
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    setInvite("");
    setRole("both");
    setOpen(false);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
      busy={busy}
      trigger={
        <DialogTrigger
          render={
            <Button size="xs" variant="outline">
              {gt`Join a cluster`}
            </Button>
          }
        />
      }
      title={gt`Join ${{ environment: environmentLabel }} to a cluster`}
      description={
        <T>
          This joins <Var>{environmentLabel}</Var>, not this app. To connect this app to a cluster's
          machines, use Join a cluster under Clusters · This device.
        </T>
      }
      error={error}
      submitLabel={busy ? gt`Joining…` : gt({ context: "verb, joins a cluster" })`Join`}
      canSubmit={invite.trim() !== ""}
      onSubmit={() => void submit()}
    >
      <InvitationField
        value={invite}
        onChange={setInvite}
        disabled={busy}
        hint={
          <T>
            Make one for a machine on a member of the cluster, with Invite there or{" "}
            <code>t3 cluster invite</code>.
          </T>
        }
      />
      <ChoiceSelect
        label={gt`How it joins`}
        value={role}
        choices={roleChoices}
        disabled={busy}
        onChange={setRole}
      />
    </FormDialog>
  );
}

function ShareAction({
  environmentId,
  cluster,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  // The failure cause holds the request, and with it the invitation; keep it out of the console.
  const share = useAtomCommand(environmentClusters.share, {
    reportFailure: false,
    reportDefect: false,
  });
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await share({
      environmentId,
      input: { cluster: cluster.cluster, invite: invite.trim() },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Shared ${{ name: cluster.name }} with ${{ other: result.value.name }}`,
    });
    setInvite("");
    setOpen(false);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
      busy={busy}
      trigger={
        <DialogTrigger
          render={
            <Button size="xs" variant="outline">
              {gt`Share with another cluster`}
            </Button>
          }
        />
      }
      title={gt`Share ${{ name: cluster.name }} with another cluster`}
      description={
        <T>
          Every machine in <Var>{cluster.name}</Var>, including ones added later, lets the other
          cluster's members in. This cluster gets no access to their machines. Every member here can
          read the invitation.
        </T>
      }
      error={error}
      submitLabel={busy ? gt`Sharing…` : gt({ context: "verb, shares a cluster" })`Share`}
      canSubmit={invite.trim() !== ""}
      onSubmit={() => void submit()}
    >
      <InvitationField
        value={invite}
        onChange={setInvite}
        disabled={busy}
        hint={
          <T>
            Paste an invitation the other cluster made for a cluster, with Invite → Another cluster
            there or <code>t3 cluster invite --for-cluster</code>.
          </T>
        }
      />
    </FormDialog>
  );
}

function InviteAction({
  environmentId,
  cluster,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: ClusterInfo;
}) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const roleChoices = useRoleChoices();
  // The answer is a credential; keep it out of the console.
  const invite = useAtomCommand(environmentClusters.invite, {
    reportFailure: false,
    reportDefect: false,
  });
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<ClusterInviteTarget>("server");
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [admit, setAdmit] = useState(false);
  const [reusable, setReusable] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState(defaultClusterInviteTtlSeconds("server"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    readonly target: ClusterInviteTarget;
    readonly invite: ClusterInviteCreated;
  } | null>(null);
  const reset = () => {
    setTarget("server");
    setRole("both");
    setAdmit(false);
    setReusable(false);
    setTtlSeconds(defaultClusterInviteTtlSeconds("server"));
    setError(null);
    setCreated(null);
  };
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
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    setCreated({ target, invite: result.value });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger
        render={
          <Button size="xs" variant="outline">
            <PlusIcon className="size-3" />
            {gt({ context: "verb, invites a member to a cluster" })`Invite`}
          </Button>
        }
      />
      {created !== null ? (
        <CreatedInvitation
          clusterName={cluster.name}
          target={created.target}
          invite={created.invite}
        />
      ) : (
        <FormDialogPopup
          busy={busy}
          title={gt`Invite to ${{ name: cluster.name }}`}
          description={
            <T>
              Nothing joins by being added here. The invited machine or device redeems the
              invitation itself, while this environment's server is running.
            </T>
          }
          error={error}
          submitLabel={busy ? gt`Making…` : gt`Make invitation`}
          canSubmit
          onSubmit={() => void submit()}
        >
          <ChoiceSelect
            label={gt`Who it is for`}
            value={target}
            choices={CLUSTER_INVITE_TARGET_CHOICES.map((choice) => ({
              value: choice.target,
              label: m(choice.label),
              description: m(choice.description),
            }))}
            disabled={busy}
            onChange={(next) => {
              setTarget(next);
              setTtlSeconds(defaultClusterInviteTtlSeconds(next));
            }}
          />
          {target === "server" ? (
            <>
              <ChoiceSelect
                label={gt`How it joins`}
                value={role}
                choices={roleChoices}
                disabled={busy}
                onChange={setRole}
              />
              <CheckRow
                checked={role !== "provideOnly" && admit}
                disabled={busy || role === "provideOnly"}
                onChange={setAdmit}
                title={gt`May invite and remove members`}
                description={gt`It can also share the cluster with another one.`}
              />
            </>
          ) : null}
          {target === "cluster" ? null : (
            <CheckRow
              checked={reusable}
              disabled={busy}
              onChange={setReusable}
              title={gt({ context: "an invitation any number of members can use" })`Reusable`}
              description={gt`Any number of members can join with it until it expires, as a clusters file needs. Anyone who reads it can join.`}
            />
          )}
          <ChoiceSelect
            label={gt`Expires after`}
            value={String(ttlSeconds)}
            choices={CLUSTER_INVITE_TTL_CHOICES.map((choice) => ({
              value: String(choice.seconds),
              label: m(choice.label),
            }))}
            disabled={busy}
            onChange={(next) => setTtlSeconds(Number(next))}
          />
        </FormDialogPopup>
      )}
    </Dialog>
  );
}

function CheckRow({
  checked,
  disabled,
  onChange,
  title,
  description,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <span className="min-w-0 space-y-0.5">
        <span className="block font-medium text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

/** The one time an invitation's code is shown: it is not kept, so it cannot be shown again. */
function CreatedInvitation({
  clusterName,
  target,
  invite,
}: {
  readonly clusterName: string;
  readonly target: ClusterInviteTarget;
  readonly invite: ClusterInviteCreated;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useFormatTime();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) =>
      failureToast(gt`Could not copy the invitation`, error.message || gt`Select it and copy it.`),
  });
  return (
    <DialogPopup className="max-w-md">
      <DialogHeader>
        <DialogTitle>{gt`Invitation to ${{ name: clusterName }}`}</DialogTitle>
        <DialogDescription>
          {gt`Copy it now. It is shown once and expires ${{ time: formatTime(invite.expiresAt) }}.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <Textarea
            data-broadcast-field
            readOnly
            aria-label={gt`Invitation`}
            value={invite.token}
            rows={4}
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
          {clusterInviteShowsQr(target, invite.token) ? (
            <div className="flex flex-col items-center gap-2">
              <div className="w-fit rounded-xl bg-white p-3">
                <QRCodeSvg
                  value={invite.token}
                  size={208}
                  level="L"
                  marginSize={1}
                  title={gt`Cluster invitation. Scan to copy it on the device`}
                />
              </div>
              <p className="text-center text-xs text-muted-foreground">
                <T>Scan it with the device's camera to copy the invitation there.</T>
              </p>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{clusterInviteInstructions(target, m)}</p>
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" onClick={() => copyToClipboard(invite.token, undefined)}>
          {isCopied ? <CheckIcon aria-hidden /> : null}
          {isCopied ? gt`Copied` : gt`Copy invitation`}
        </Button>
        <DialogClose render={<Button type="button" />}>
          <T>Done</T>
        </DialogClose>
      </DialogFooter>
    </DialogPopup>
  );
}
