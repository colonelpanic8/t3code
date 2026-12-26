import { useAtomValue } from "@effect/atom-react";
import {
  CLUSTER_INVITE_TARGET_CHOICES,
  CLUSTER_INVITE_TTL_CHOICES,
  CLUSTER_SERVER_ROLE_CHOICES,
  type ClusterInviteTarget,
  clusterInviteInstructions,
  clusterInviteRequest,
  clusterInviteShowsQr,
  clusterInviteUseText,
  clusterMemberWords,
  defaultClusterInviteTtlSeconds,
  parseClusterAddresses,
} from "@t3tools/client-runtime/cluster";
import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ClusterInfo,
  ClusterInviteCreated,
  ClusterInviteInfo,
  ClusterMemberInfo,
  ClusterServerRole,
} from "@t3tools/contracts/cluster";
import * as DateTime from "effect/DateTime";
import { CheckIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";

import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { requestConfirmDialog } from "~/confirmDialog";
import { deviceClusters } from "~/state/clusters";
import { environmentClusters } from "~/state/environmentClusters";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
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
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";

/** An environment a cluster action runs on. */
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

// The server's refusal is advice the user acts on, so it is shown whole.
export const failureToast = (title: string, description: string | null) => {
  if (description === null) return;
  toastManager.add(
    stackedThreadToast({ type: "error", title, description, data: { fullDescription: true } }),
  );
};

const useFormatTime = () => {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (time: DateTime.Utc) => formatAccessTimestamp(DateTime.formatIso(time), timestampFormat);
};

/** Why some of a cluster's actions are missing, one line each. */
export function ClusterNotes({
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

export function ClusterGroup({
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

export function RemoveMemberDialog({
  environmentId,
  cluster,
  member,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: Pick<ClusterInfo, "cluster" | "name">;
  readonly member: Pick<ClusterMemberInfo, "key" | "label"> | null;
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

export function OpenInvitations({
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
export function ClusterOffering({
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

/** Creates a cluster on one of the environments this client may manage. */
export function CreateClusterAction({
  hosts,
  trigger,
}: {
  readonly hosts: ReadonlyArray<ClusterActionHost>;
  readonly trigger: ReactElement;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const accessChoices = useAccessChoices();
  const create = useAtomCommand(environmentClusters.create, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [offer, setOffer] = useState<AuthMcpClientAccess>("full-access");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = hosts.find((each) => each.environmentId === picked) ?? hosts[0];
  const submit = async () => {
    if (host === undefined) return;
    setBusy(true);
    setError(null);
    const result = await create({
      environmentId: host.environmentId,
      input: { name: name.trim(), offer },
    });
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
      trigger={<DialogTrigger render={trigger} />}
      title={gt`Create a cluster`}
      description={
        <T>
          The machine you pick becomes its first member and may invite the others. Each machine and
          device joins with an invitation.
        </T>
      }
      error={error}
      submitLabel={busy ? gt`Creating…` : gt({ context: "verb, creates a cluster" })`Create`}
      canSubmit={name.trim() !== "" && host !== undefined}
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
      {hosts.length > 1 && host !== undefined ? (
        <ChoiceSelect
          label={gt`First member`}
          value={host.environmentId}
          choices={hosts.map((each) => ({ value: each.environmentId, label: each.label }))}
          disabled={busy}
          onChange={setPicked}
        />
      ) : null}
      <ChoiceSelect
        label={gt`What members' agents may do there`}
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

const THIS_DEVICE = "this-device";

/** Joins this device, or one of the environments this client may manage, to a cluster. */
export function JoinClusterAction({
  hosts,
  trigger,
}: {
  readonly hosts: ReadonlyArray<ClusterActionHost>;
  readonly trigger: ReactElement;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const roleChoices = useRoleChoices();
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
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState("");
  const [who, setWho] = useState<string>(THIS_DEVICE);
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = hosts.find((each) => each.environmentId === who);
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
    if (result._tag !== "Success") {
      setError(commandFailure(result));
      return;
    }
    setInvite("");
    setRole("both");
    setLabel("");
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
      trigger={<DialogTrigger render={trigger} />}
      title={gt`Join a cluster`}
      description={
        host === undefined ? (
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
        )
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
          host === undefined ? (
            <T>Make one with Invite a device on a member of the cluster.</T>
          ) : (
            <T>
              Make one with Invite a machine on a member of the cluster, or with{" "}
              <code>t3 cluster invite</code>.
            </T>
          )
        }
      />
      {hosts.length > 0 ? (
        <ChoiceSelect
          label={gt`What joins`}
          value={who}
          choices={[
            { value: THIS_DEVICE, label: gt`This device` },
            ...hosts.map((each) => ({ value: each.environmentId, label: each.label })),
          ]}
          disabled={busy}
          onChange={setWho}
        />
      ) : null}
      {host === undefined ? (
        <label className="block space-y-1.5">
          <span className="block text-xs font-medium text-foreground">
            <T>Name for this device</T>
          </span>
          <Input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={deviceLabel}
            maxLength={120}
            disabled={busy}
            nativeInput
          />
          <span className="block text-xs text-muted-foreground">
            <T>What the cluster's other members see this device as.</T>
          </span>
        </label>
      ) : (
        <ChoiceSelect
          label={gt`How it joins`}
          value={role}
          choices={roleChoices}
          disabled={busy}
          onChange={setRole}
        />
      )}
    </FormDialog>
  );
}

export function ShareAction({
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

/** Makes an invitation for `target` on `environmentId`, which must be able to admit. */
export function InviteAction({
  environmentId,
  cluster,
  target,
  trigger,
}: {
  readonly environmentId: EnvironmentId;
  readonly cluster: Pick<ClusterInfo, "cluster" | "name">;
  readonly target: ClusterInviteTarget;
  readonly trigger: ReactElement;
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
  const [role, setRole] = useState<ClusterServerRole>("both");
  const [admit, setAdmit] = useState(false);
  const [reusable, setReusable] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState(defaultClusterInviteTtlSeconds(target));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ClusterInviteCreated | null>(null);
  const reset = () => {
    setRole("both");
    setAdmit(false);
    setReusable(false);
    setTtlSeconds(defaultClusterInviteTtlSeconds(target));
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
    setCreated(result.value);
  };
  const targetChoice = CLUSTER_INVITE_TARGET_CHOICES.find((choice) => choice.target === target);
  const title =
    target === "server"
      ? gt`Invite a machine to ${{ name: cluster.name }}`
      : target === "client"
        ? gt`Invite a device to ${{ name: cluster.name }}`
        : gt`Invite another cluster to ${{ name: cluster.name }}`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger render={trigger} />
      {created !== null ? (
        <CreatedInvitation clusterName={cluster.name} target={target} invite={created} />
      ) : (
        <FormDialogPopup
          busy={busy}
          title={title}
          description={
            <>
              {targetChoice === undefined ? null : `${m(targetChoice.description)} `}
              <T>
                Nothing joins by being added here. It redeems the invitation itself, while this
                environment's server is running.
              </T>
            </>
          }
          error={error}
          submitLabel={busy ? gt`Making…` : gt`Make invitation`}
          canSubmit
          onSubmit={() => void submit()}
        >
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

/** Text to copy, with its own copy button. */
function CopyField({
  label,
  value,
  rows,
  copyLabel,
}: {
  readonly label: string;
  readonly value: string;
  readonly rows: number;
  readonly copyLabel: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) =>
      failureToast(gt`Could not copy it`, error.message || gt`Select it and copy it.`),
  });
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{label}</span>
        <Button size="xs" variant="ghost" onClick={() => copyToClipboard(value, undefined)}>
          {isCopied ? <CheckIcon aria-hidden /> : null}
          {isCopied ? gt`Copied` : copyLabel}
        </Button>
      </div>
      <Textarea
        data-broadcast-field
        readOnly
        aria-label={label}
        value={value}
        rows={rows}
        spellCheck={false}
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.currentTarget.select()}
      />
    </div>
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
                <T>On the device, choose Join a cluster and scan this.</T>
              </p>
            </div>
          ) : null}
          {target === "server" ? (
            <CopyField
              label={gt`Run this on the other machine`}
              value={`t3 cluster join ${invite.token}`}
              rows={4}
              copyLabel={gt`Copy command`}
            />
          ) : null}
          <CopyField
            label={gt`Invitation`}
            value={invite.token}
            rows={target === "server" ? 3 : 4}
            copyLabel={gt`Copy invitation`}
          />
          <p className="text-xs text-muted-foreground">{clusterInviteInstructions(target, m)}</p>
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <DialogClose render={<Button type="button" />}>
          <T>Done</T>
        </DialogClose>
      </DialogFooter>
    </DialogPopup>
  );
}
