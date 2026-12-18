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
import { PlusIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { deviceClusters } from "~/state/clusters";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "../../textDirection";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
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
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const TONE_DOT_CLASSNAME: Record<ClusterStatus["tone"], string> = {
  ok: "bg-success",
  idle: "bg-muted-foreground/30",
  problem: "bg-destructive",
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

export function ClustersSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { clusters } = useAtomValue(deviceClusters.stateValueAtom);
  return (
    <SettingsSection
      {...searchableSetting("clusters")}
      title={gt`Clusters · This device`}
      description={gt`This app is the member here. It connects to every machine in a cluster it joins.`}
      headerAction={<JoinClusterAction />}
    >
      {clusters.length === 0 ? (
        <SettingsRow
          title={gt`No clusters`}
          description={gt`A cluster is a group of your machines and devices that trust each other. Join one with an invitation and this app connects to every machine in it, with no pairing code for each.`}
        />
      ) : (
        clusters.map((cluster) => <ClusterRows key={cluster.cluster} cluster={cluster} />)
      )}
    </SettingsSection>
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

  const failed = (title: string, description: string | null) => {
    if (description === null) return;
    toastManager.add(stackedThreadToast({ type: "error", title, description }));
  };
  const syncNow = async () => {
    setBusy("sync");
    const result = await sync(cluster.cluster);
    setBusy(null);
    failed(gt`Could not sync ${{ name: cluster.name }}`, commandFailure(result));
  };
  const leaveCluster = async () => {
    const confirmed = await (requestConfirmDialog(
      ended
        ? gt`Remove ${{ name: cluster.name }}? The machines it added are removed from this app too.`
        : gt`Leave ${{ name: cluster.name }}? This device is signed out of its machines, and the ones it added are removed from this app.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy("leave");
    const result = await leave(cluster.cluster);
    setBusy(null);
    failed(
      ended
        ? gt`Could not remove ${{ name: cluster.name }}`
        : gt`Could not leave ${{ name: cluster.name }}`,
      commandFailure(result),
    );
  };

  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-medium text-foreground" dir={textDirection(cluster.name)}>
            {cluster.name}
          </h3>
          <p
            className={
              status.tone === "problem"
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {status.text}
          </p>
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          {ended ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void syncNow()}
            >
              {busy === "sync" ? gt`Syncing…` : gt`Sync now`}
            </Button>
          )}
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={busy !== null}
            onClick={() => void leaveCluster()}
          >
            {ended
              ? busy === "leave"
                ? gt`Removing…`
                : gt({ context: "verb, removes an ended cluster from this app" })`Remove`
              : busy === "leave"
                ? gt`Leaving…`
                : gt({ context: "verb, leaves a cluster" })`Leave`}
          </Button>
        </div>
      </div>
      <ul className="mt-3 space-y-2" aria-label={gt`Members of ${{ name: cluster.name }}`}>
        {cluster.members.map((member) => (
          <ClusterMemberItem key={member.key} member={member} />
        ))}
      </ul>
    </div>
  );
}

function ClusterMemberItem({ member }: { readonly member: ClusterMemberSummary }) {
  const m = useMessages();
  const status = clusterMemberStatus(member, m);
  return (
    <li className="flex items-start gap-1.5">
      <span className="flex min-h-5 items-center">
        <ConnectionStatusDot dotClassName={TONE_DOT_CLASSNAME[status.tone]} pingClassName={null} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-foreground" dir={textDirection(member.label)}>
          {member.label}
        </p>
        <p
          className={
            status.tone === "problem" ? "text-xs text-destructive" : "text-xs text-muted-foreground"
          }
        >
          {status.text}
        </p>
      </div>
    </li>
  );
}

function JoinClusterAction() {
  const gt = useGT();
  const formId = useId();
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <DialogTrigger
        render={
          <Button size="xs" variant="default">
            <PlusIcon className="size-3" />
            {gt`Join a cluster`}
          </Button>
        }
      />
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Join a cluster</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              This app connects to every machine in the cluster, now and as machines join it. Each
              machine lists this device in its Sharing & access, and removing this device from the
              cluster signs it out of all of them.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="space-y-4"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-foreground">
                <T>Invitation</T>
              </span>
              <Input
                value={invite}
                onChange={(event) => setInvite(event.target.value)}
                placeholder={gt`Paste the invitation code`}
                disabled={busy}
                nativeInput
                spellCheck={false}
              />
              <span className="block text-xs text-muted-foreground">
                <T>
                  Make one on a machine that is in the cluster with{" "}
                  <code>t3 cluster invite --client</code>.
                </T>
              </span>
            </label>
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
          <Button form={formId} type="submit" disabled={busy || invite.trim() === ""}>
            {busy ? gt`Joining…` : gt({ context: "verb, joins a cluster" })`Join`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
