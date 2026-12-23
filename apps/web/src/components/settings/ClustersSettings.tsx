import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type ClusterOutsider,
  type ClusterOverview,
  type ClusterOverviewMember,
  type ClusterReachCell,
  type ClusterReachKind,
  clusterMemberCountText,
  clusterOutsiderText,
  clusterOutsiders,
  clusterOverviews,
  clusterReachGrid,
  clusterReachKindText,
  clusterRoleWords,
  clusterStatus,
} from "@t3tools/client-runtime/cluster";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClusterId, ClusterInfo } from "@t3tools/contracts/cluster";
import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useContext, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { deviceClusters } from "~/state/clusters";
import { environmentClusters, useClusterHosts } from "~/state/environmentClusters";
import { useAtomCommand } from "~/state/use-atom-command";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { Button } from "../ui/button";
import {
  type ClusterActionHost,
  ClusterGroup,
  ClusterNotes,
  ClusterOffering,
  CreateClusterAction,
  failureToast,
  InviteAction,
  JoinClusterAction,
  OpenInvitations,
  RemoveMemberDialog,
  ShareAction,
  useCommandFailure,
} from "./ClusterDialogs";
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
import { SettingsPageContainer, SettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function ClustersSettingsPanel() {
  return (
    <SettingsPageContainer width="wide">
      <ClustersPage />
    </SettingsPageContainer>
  );
}

const useFormatEpoch = () => {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (seconds: number) =>
    formatAccessTimestamp(new Date(seconds * 1_000).toISOString(), timestampFormat);
};

const useRelativeEpoch = () => {
  const m = useMessages();
  return (seconds: number) =>
    formatRelativeTimeLabel(new Date(seconds * 1_000).toISOString(), m, Date.now());
};

/** The trust clusters this device and the connected environments are in, one at a time. */
function ClustersPage() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const registry = useContext(RegistryContext);
  const device = useAtomValue(deviceClusters.stateValueAtom);
  const hosts = useClusterHosts();
  const states = useAtomValue(
    environmentClusters.sources(hosts.map((host) => host.environmentId).join("\n")),
  );
  // Members join, leave and report from other machines, which nothing pushes here.
  useLiveRefresh(
    () => {
      for (const host of hosts) {
        registry.refresh(
          environmentClusters.list({ environmentId: host.environmentId, input: {} }),
        );
      }
    },
    { key: "clusters-page", intervalMs: 60_000, refreshOnShow: true },
  );
  const labels = new Map(hosts.map((host) => [host.environmentId, host.label]));
  const sources = states.flatMap((state) =>
    state.clusters === undefined
      ? []
      : [
          {
            environmentId: state.environmentId,
            label: labels.get(state.environmentId) ?? state.environmentId,
            clusters: state.clusters,
          },
        ],
  );
  const manageable: ReadonlyArray<ClusterActionHost> = states
    .filter((state) => state.canManage)
    .map((state) => ({
      environmentId: state.environmentId,
      label: labels.get(state.environmentId) ?? state.environmentId,
    }));
  const overviews = clusterOverviews(device.clusters, sources);
  const [picked, setPicked] = useState<ClusterId | null>(null);
  const current = overviews.find((overview) => overview.cluster === picked) ?? overviews[0];
  const loading =
    !device.ready || states.some((state) => state.clusters === undefined && !state.failed);

  return (
    <SettingsSearchTarget {...searchableSetting("clusters")} className="max-w-4xl">
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">
        <T>Clusters</T>
      </h1>
      <p className="mt-2 max-w-[60ch] text-sm text-muted-foreground">
        <T>
          A cluster is a group of your machines and devices that trust each other. Membership
          doesn't expire. Every connection inside a cluster is made from it and renews itself.
        </T>
      </p>
      <div
        className="mt-6 flex flex-wrap gap-1.5"
        role="group"
        aria-label={gt`Clusters this device is in`}
      >
        {overviews.map((overview) => (
          <Button
            key={overview.cluster}
            size="sm-pill"
            variant={overview.cluster === current?.cluster ? "default" : "outline"}
            aria-pressed={overview.cluster === current?.cluster}
            onClick={() => setPicked(overview.cluster)}
          >
            <span dir={textDirection(overview.name)}>{overview.name}</span>
          </Button>
        ))}
        <JoinClusterAction
          hosts={manageable}
          trigger={
            <Button size="sm-pill" variant="ghost-muted">
              {gt`Join a cluster`}
            </Button>
          }
        />
        {manageable.length > 0 ? (
          <CreateClusterAction
            hosts={manageable}
            trigger={
              <Button size="sm-pill" variant="ghost-muted">
                {gt`Create a cluster`}
              </Button>
            }
          />
        ) : null}
      </div>
      {current === undefined ? (
        <p className="mt-8 max-w-[60ch] text-sm text-muted-foreground" role="status">
          {loading ? (
            <T>Loading clusters…</T>
          ) : (
            <T>
              This device isn't in a cluster yet. Join one with an invitation, or create one on a
              machine you manage.
            </T>
          )}
        </p>
      ) : (
        <ClusterView
          key={current.cluster}
          overview={current}
          manageable={new Set(manageable.map((host) => host.environmentId))}
        />
      )}
    </SettingsSearchTarget>
  );
}

/** The connected environment that invites and removes for this client, when there is one. */
const adminHostOf = (overview: ClusterOverview, manageable: ReadonlySet<EnvironmentId>) =>
  overview.hosts.find(
    (host) =>
      host.info.standing === "member" && host.info.canAdmit && manageable.has(host.environmentId),
  );

function ClusterView({
  overview,
  manageable,
}: {
  readonly overview: ClusterOverview;
  readonly manageable: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatEpoch = useFormatEpoch();
  const formatTime = (time: ClusterInfo["joinedAt"]) => formatEpoch(time.epochMilliseconds / 1_000);
  const admin = adminHostOf(overview, manageable);
  const creator = overview.hosts.find((host) => host.info.holdsCreatingKey);
  const offers = new Set(
    overview.hosts.filter((host) => host.info.standing === "member").map((host) => host.info.offer),
  );
  const [offer] = offers;
  const deviceStanding = overview.device?.standing;
  const ended =
    deviceStanding === "ended" ||
    (deviceStanding === undefined &&
      overview.hosts.every((host) => host.info.standing === "ended"));

  return (
    <>
      <div className="mt-7 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2
            className="text-4xl font-bold leading-none tracking-tight text-foreground"
            dir={textDirection(overview.name)}
          >
            {overview.name}
          </h2>
          <dl className="mt-3.5 flex flex-wrap gap-x-7 gap-y-2 text-sm">
            <Fact label={gt`Members`} value={clusterMemberCountText(overview, m)} />
            {creator === undefined ? null : (
              <Fact
                label={gt`Started on`}
                value={gt`${{ machine: creator.label }}, ${{ date: formatTime(creator.info.joinedAt) }}`}
              />
            )}
            {deviceStanding === "member" && overview.device !== undefined ? (
              <Fact
                label={gt`This device joined`}
                value={formatEpoch(overview.device.joinedAt / 1_000)}
              />
            ) : null}
            {offer === undefined ? null : (
              <Fact
                label={gt`Agents on members may`}
                value={offers.size === 1 ? m(accessConfig[offer].label) : gt`Varies by member`}
              />
            )}
          </dl>
        </div>
        {admin === undefined ? null : (
          <div className="flex flex-wrap gap-2">
            <InviteAction
              environmentId={admin.environmentId}
              cluster={admin.info}
              target="server"
              trigger={<Button>{gt`Invite a machine`}</Button>}
            />
            <InviteAction
              environmentId={admin.environmentId}
              cluster={admin.info}
              target="client"
              trigger={<Button variant="outline">{gt`Invite a device`}</Button>}
            />
          </div>
        )}
      </div>
      {ended ? (
        <p className="mt-6 max-w-[62ch] text-sm text-destructive">
          <T>
            This device and the environments you manage are no longer in this cluster. Remove it
            from each of them under Members.
          </T>
        </p>
      ) : admin === undefined ? (
        <p className="mt-4 max-w-[62ch] text-xs text-muted-foreground">
          <T>
            To invite or remove members, connect this app to a member that can admit and that you
            manage.
          </T>
        </p>
      ) : null}
      <ReachSection overview={overview} />
      <MembersSection overview={overview} admin={admin} manageable={manageable} />
      <InvitationsSection overview={overview} manageable={manageable} />
      <HowItWorks />
      <OutsidersSection overview={overview} admin={admin} />
    </>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium text-foreground">{value}</dd>
    </div>
  );
}

function PageSection({
  title,
  description,
  action,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="mt-11">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} className="text-base font-semibold text-foreground">
          {title}
        </h2>
        {action}
      </div>
      {description === undefined ? null : (
        <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">{description}</p>
      )}
      {children}
    </section>
  );
}

const MARK_CLASSNAME: Record<ClusterReachKind | "self", string> = {
  cluster: "rounded-full bg-primary ring-4 ring-primary/20",
  fleet: "rounded-full border-2 border-muted-foreground/70",
  manual: "rounded-[3px] border-2 border-foreground/60",
  waiting: "rounded-full border-2 border-dotted border-warning",
  unknown: "rounded-full border border-dashed border-muted-foreground/50",
  self: "h-0.5! w-3.5! rounded-none bg-border",
};

function Mark({
  kind,
  small = false,
}: {
  readonly kind: ClusterReachKind | "self";
  readonly small?: boolean;
}) {
  return (
    <i
      aria-hidden
      className={cn(
        "block shrink-0",
        small ? "size-3 ring-0" : "size-4.5",
        MARK_CLASSNAME[kind],
        small && kind === "cluster" ? "ring-0" : null,
      )}
    />
  );
}

const memberName = (member: ClusterOverviewMember, thisDevice: string) =>
  member.isDevice ? thisDevice : member.label;

function ReachSection({ overview }: { readonly overview: ClusterOverview }) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const sync = useAtomCommand(environmentClusters.sync, { reportFailure: false });
  const syncDevice = useAtomCommand(deviceClusters.sync, { reportFailure: false });
  const [syncing, setSyncing] = useState(false);
  const grid = clusterReachGrid(overview);
  const deviceRow = grid.rows.findIndex((row) => row.isDevice);
  const firstOf = (row: number) => {
    const column = grid.cells[row]?.findIndex((cell) => cell.kind !== "self") ?? -1;
    return column < 0 ? null : { row, column };
  };
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const firstKind = (kind: ClusterReachKind) => {
    const row = grid.cells.findIndex((cells) => cells.some((cell) => cell.kind === kind));
    return row < 0
      ? null
      : { row, column: grid.cells[row]!.findIndex((cell) => cell.kind === kind) };
  };
  const shown =
    selected ??
    (deviceRow >= 0 ? firstOf(deviceRow) : null) ??
    firstKind("cluster") ??
    firstKind("fleet") ??
    (grid.rows.length > 0 ? firstOf(0) : null);
  const kinds = new Set(grid.cells.flat().map((cell) => cell.kind));
  const legend = (["cluster", "fleet", "manual", "waiting", "unknown"] as const).filter(
    (kind) => kind === "cluster" || kind === "fleet" || kind === "waiting" || kinds.has(kind),
  );

  const syncNow = async () => {
    setSyncing(true);
    const results = await Promise.all([
      ...(overview.device?.standing === "member" ? [syncDevice(overview.cluster)] : []),
      ...overview.hosts
        .filter((host) => host.info.standing === "member")
        .map((host) => sync({ environmentId: host.environmentId, input: {} })),
    ]);
    setSyncing(false);
    for (const result of results) {
      failureToast(gt`Could not sync ${{ name: overview.name }}`, commandFailure(result));
    }
  };

  return (
    <PageSection
      title={gt`Who reaches whom`}
      description={gt`Each row is a member reaching out. Each column is a member that serves. A device reaches but never serves.`}
      action={
        <Button size="xs" variant="ghost" disabled={syncing} onClick={() => void syncNow()}>
          {syncing ? gt`Syncing…` : gt`Sync now`}
        </Button>
      }
    >
      {grid.rows.length === 0 || grid.columns.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          <T>No member serves yet, so there is nothing to reach.</T>
        </p>
      ) : (
        <div className="@container mt-4">
          <div className="grid items-start gap-5 @min-[50rem]:grid-cols-[minmax(0,1fr)_15.5rem]">
            <div className="overflow-x-auto">
              <table className="-m-1.5 border-separate border-spacing-1.5">
                <thead>
                  <tr>
                    <th />
                    {grid.columns.map((column) => (
                      <th
                        key={column.key}
                        scope="col"
                        className="pb-0.5 align-bottom text-xs font-medium text-muted-foreground"
                      >
                        <span
                          className="mx-auto line-clamp-3 w-16 text-center leading-tight wrap-break-word"
                          dir={textDirection(column.label)}
                        >
                          {column.label}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grid.rows.map((row, rowIndex) => (
                    <tr key={row.key}>
                      <th
                        scope="row"
                        className="pe-2 text-start text-xs font-medium whitespace-nowrap"
                      >
                        <span className="flex items-center gap-1.5">
                          <b
                            className="text-sm font-medium text-foreground"
                            dir={textDirection(row.label)}
                          >
                            {row.label}
                          </b>
                          {row.isDevice ? (
                            <span className="rounded-full bg-primary px-1.5 text-2xs font-semibold text-primary-foreground">
                              <T>this device</T>
                            </span>
                          ) : null}
                        </span>
                        <span className="block text-muted-foreground">
                          {row.kind === "server"
                            ? gt({ context: "a cluster member that hosts an environment" })`Machine`
                            : gt({ context: "a cluster member that runs the app" })`Device`}
                        </span>
                      </th>
                      {grid.columns.map((column, columnIndex) => {
                        const cell = grid.cells[rowIndex]![columnIndex]!;
                        if (cell.kind === "self") {
                          return (
                            <td key={column.key}>
                              <div
                                className="mx-auto grid size-10 place-items-center rounded-lg border border-dashed border-border opacity-50 sm:size-13"
                                aria-label={gt`${{ member: column.label }} itself`}
                              >
                                <Mark kind="self" />
                              </div>
                            </td>
                          );
                        }
                        const pressed = shown?.row === rowIndex && shown.column === columnIndex;
                        const show = () => setSelected({ row: rowIndex, column: columnIndex });
                        return (
                          <td key={column.key}>
                            <button
                              type="button"
                              aria-pressed={pressed}
                              aria-label={gt`${{ from: memberName(row, gt`This device`) }} reaches ${{ to: column.label }}: ${{ kind: clusterReachKindText(cell.kind, m).label }}`}
                              className={cn(
                                "mx-auto grid size-10 cursor-pointer place-items-center rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:size-13",
                                pressed
                                  ? "border-foreground"
                                  : "border-border hover:border-foreground",
                                row.isDevice && !pressed ? "border-primary/50" : null,
                              )}
                              onClick={show}
                              onFocus={show}
                              onMouseEnter={show}
                            >
                              <Mark kind={cell.kind} />
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {shown === null ? null : (
              <ReachDetail
                row={grid.rows[shown.row]!}
                column={grid.columns[shown.column]!}
                cell={grid.cells[shown.row]![shown.column]!}
              />
            )}
          </div>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-3 text-xs">
        {legend.map((kind) => {
          const text = clusterReachKindText(kind, m);
          return (
            <div key={kind} className="flex max-w-60 items-start gap-2">
              <span className="mt-0.5">
                <Mark kind={kind} small />
              </span>
              <p>
                <b className="block font-semibold text-foreground">{text.label}</b>
                <span className="text-muted-foreground">{text.description}</span>
              </p>
            </div>
          );
        })}
      </div>
    </PageSection>
  );
}

function ReachDetail({
  row,
  column,
  cell,
}: {
  readonly row: ClusterOverviewMember;
  readonly column: ClusterOverviewMember;
  readonly cell: ClusterReachCell;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatEpoch = useFormatEpoch();
  const relative = useRelativeEpoch();
  if (cell.kind === "self") return null;
  const text = clusterReachKindText(cell.kind, m);
  const reach = cell.reach;
  return (
    <aside
      className="rounded-lg border border-border p-4 text-sm @min-[50rem]:min-h-66"
      aria-live="polite"
    >
      <p className="text-base leading-snug font-semibold text-foreground">
        <T>
          <Var>{memberName(row, gt`This device`)}</Var>{" "}
          <em className="font-medium text-muted-foreground not-italic">reaches</em>{" "}
          <Var>{column.label}</Var>
        </T>
      </p>
      <p className="mt-3.5 mb-2.5 flex items-center gap-2 font-semibold text-foreground">
        <Mark kind={cell.kind} small />
        {text.label}
      </p>
      <p className="text-muted-foreground">{text.detail}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5">
        {reach?.failing ? (
          <>
            <dt className="text-muted-foreground">
              <T>Last attempt</T>
            </dt>
            <dd className="text-destructive">
              <T>Failed</T>
            </dd>
          </>
        ) : null}
        {reach?.usedAt === undefined ? null : (
          <>
            <dt className="text-muted-foreground">
              <T>Last used</T>
            </dt>
            <dd>{formatEpoch(reach.usedAt)}</dd>
          </>
        )}
        {reach?.expiresAt === undefined ? null : (
          <>
            <dt className="text-muted-foreground">
              <T>Lasts until</T>
            </dt>
            <dd>{formatEpoch(reach.expiresAt)}</dd>
          </>
        )}
        {row.kind === "server" && row.access !== undefined ? (
          <>
            <dt className="text-muted-foreground">
              <T>Agents may</T>
            </dt>
            <dd>{m(accessConfig[row.access].label)}</dd>
          </>
        ) : null}
        {cell.report === undefined ? null : (
          <>
            <dt className="text-muted-foreground">
              <T>Reported</T>
            </dt>
            <dd>{row.isDevice ? gt`Now` : relative(cell.report.heardAt)}</dd>
          </>
        )}
      </dl>
    </aside>
  );
}

function MemberIcon({ member }: { readonly member: ClusterOverviewMember }) {
  const Icon = member.kind === "server" ? MonitorIcon : SmartphoneIcon;
  return <Icon aria-hidden className="size-4.5 text-muted-foreground" />;
}

function MembersSection({
  overview,
  admin,
  manageable,
}: {
  readonly overview: ClusterOverview;
  readonly admin: ClusterOverview["hosts"][number] | undefined;
  readonly manageable: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const [removing, setRemoving] = useState<ClusterOverviewMember | null>(null);
  return (
    <PageSection
      title={gt({ context: "heading, the members of a cluster" })`Members`}
      description={gt`What each member does in ${{ name: overview.name }}. Only members that can admit may invite or remove others.`}
    >
      <ul className="mt-3 border-t border-border">
        {overview.members.map((member) => (
          <MemberRow
            key={member.key}
            overview={overview}
            member={member}
            manageable={manageable}
            {...(admin !== undefined &&
            !member.isDevice &&
            member.environmentId !== admin.environmentId
              ? { onRemove: () => setRemoving(member) }
              : {})}
          />
        ))}
      </ul>
      {admin === undefined ? null : (
        <RemoveMemberDialog
          environmentId={admin.environmentId}
          cluster={admin.info}
          member={removing}
          onClose={() => setRemoving(null)}
        />
      )}
    </PageSection>
  );
}

function MemberRow({
  overview,
  member,
  manageable,
  onRemove,
}: {
  readonly overview: ClusterOverview;
  readonly member: ClusterOverviewMember;
  readonly manageable: ReadonlySet<EnvironmentId>;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatEpoch = useFormatEpoch();
  const relative = useRelativeEpoch();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const host =
    member.host !== undefined && manageable.has(member.host.environmentId)
      ? member.host
      : undefined;
  const report = overview.reports.get(member.key);
  const status =
    member.isDevice && overview.device !== undefined ? clusterStatus(overview.device, m) : null;
  const when = member.isDevice
    ? status?.tone === "problem"
      ? status.text
      : overview.device === undefined
        ? gt`This device`
        : gt`This device, joined ${{ date: formatEpoch(overview.device.joinedAt / 1_000) }}`
    : member.host?.info.holdsCreatingKey
      ? gt`Started the cluster, ${{ date: formatEpoch(member.host.info.joinedAt.epochMilliseconds / 1_000) }}`
      : report === undefined
        ? gt`Hasn't reported`
        : gt`Heard from ${{ time: relative(report.heardAt) }}`;
  const canOpen = member.isDevice || host !== undefined;
  return (
    <li className="border-b border-border">
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1 px-1 py-2.5 sm:grid-cols-[1.5rem_11rem_minmax(0,1fr)_auto]">
        <MemberIcon member={member} />
        <div className="min-w-0">
          <b
            className="block truncate font-semibold text-foreground"
            dir={textDirection(member.label)}
          >
            {member.label}
          </b>
          <span className="text-xs text-muted-foreground">
            {member.kind === "server"
              ? gt({ context: "a cluster member that hosts an environment" })`Machine`
              : gt({ context: "a cluster member that runs the app" })`Device`}
          </span>
        </div>
        <div className="col-span-2 col-start-2 row-start-2 flex flex-wrap gap-1.5 sm:col-span-1 sm:col-start-3 sm:row-start-1">
          {clusterRoleWords(member, m).map(({ role, text }) => (
            <span
              key={role}
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
                role === "admit" ? "border-primary text-primary" : "border-border text-foreground",
              )}
            >
              {text}
            </span>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2">
          <span
            className={cn(
              "text-end text-xs",
              status?.tone === "problem" ? "max-w-64" : "whitespace-nowrap",
              status?.tone === "problem"
                ? "text-destructive"
                : report === undefined && !member.isDevice
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
            )}
          >
            {when}
          </span>
          {canOpen ? (
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen((value) => !value)}
            >
              {gt({ context: "verb, opens a cluster member's settings" })`Manage`}
            </Button>
          ) : onRemove === undefined ? null : (
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Remove ${{ label: member.label }}`}
              onClick={onRemove}
            >
              {gt({ context: "verb, removes a member from a cluster" })`Remove`}
            </Button>
          )}
        </div>
      </div>
      {open ? (
        <div id={panelId} className="space-y-4 px-1 pb-4 sm:ps-11">
          {member.isDevice && overview.device !== undefined ? (
            <DeviceMembership overview={overview} />
          ) : null}
          {host !== undefined ? <HostMembership host={host} /> : null}
        </div>
      ) : null}
    </li>
  );
}

/** This device's own membership: sync it, or leave. */
function DeviceMembership({ overview }: { readonly overview: ClusterOverview }) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const sync = useAtomCommand(deviceClusters.sync, { reportFailure: false });
  const leave = useAtomCommand(deviceClusters.leave, { reportFailure: false });
  const [busy, setBusy] = useState<"sync" | "leave" | null>(null);
  const name = overview.name;
  const ended = overview.device?.standing === "ended";
  const syncNow = async () => {
    setBusy("sync");
    const result = await sync(overview.cluster);
    setBusy(null);
    failureToast(gt`Could not sync ${{ name }}`, commandFailure(result));
  };
  const leaveCluster = async () => {
    const confirmed = await (requestConfirmDialog(
      ended
        ? gt`Remove ${{ name }}? The machines it added are removed from this app too.`
        : gt`Leave ${{ name }}? This device is signed out of its machines, and the ones it added are removed from this app.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy("leave");
    const result = await leave(overview.cluster);
    setBusy(null);
    failureToast(
      ended ? gt`Could not remove ${{ name }}` : gt`Could not leave ${{ name }}`,
      commandFailure(result),
    );
  };
  const status = overview.device === undefined ? null : clusterStatus(overview.device, m);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === null ? null : (
        <p
          className={cn(
            "w-full text-xs",
            status.tone === "problem" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {status.text}
        </p>
      )}
      {ended ? null : (
        <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void syncNow()}>
          {busy === "sync" ? gt`Syncing…` : gt`Sync this device`}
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
            : gt`Leave with this device`}
      </Button>
    </div>
  );
}

/** A connected environment's membership: what it offers, and taking it out. */
function HostMembership({ host }: { readonly host: ClusterOverview["hosts"][number] }) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const leave = useAtomCommand(environmentClusters.leave, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const cluster = host.info;
  const member = cluster.standing === "member";
  const leaveCluster = async () => {
    const confirmed = await (requestConfirmDialog(
      member
        ? gt`Take ${{ environment: host.label }} out of ${{ name: cluster.name }}? Members lose their access to it and it loses its access to them. The members it invited stay.`
        : gt`Remove ${{ name: cluster.name }} from ${{ environment: host.label }}?`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await leave({
      environmentId: host.environmentId,
      input: { cluster: cluster.cluster },
    });
    setBusy(false);
    failureToast(gt`Could not leave ${{ name: cluster.name }}`, commandFailure(result));
  };
  return (
    <>
      <ClusterNotes cluster={cluster} canManage />
      {member ? (
        <ClusterOffering
          // Another client's change replaces the draft rather than being saved over.
          key={`${cluster.offer}\n${(cluster.urls ?? []).join("\n")}`}
          environmentId={host.environmentId}
          cluster={cluster}
          canManage
        />
      ) : null}
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={busy || cluster.managed}
        onClick={() => void leaveCluster()}
      >
        {member
          ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
          : gt({ context: "verb, clears a cluster the environment was removed from" })`Remove`}
      </Button>
    </>
  );
}

/** Open invitations and shares, for the environments here that may admit. */
function InvitationsSection({
  overview,
  manageable,
}: {
  readonly overview: ClusterOverview;
  readonly manageable: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const commandFailure = useCommandFailure();
  const unshare = useAtomCommand(environmentClusters.unshare, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const admins = overview.hosts.filter(
    (host) =>
      host.info.standing === "member" && host.info.canAdmit && manageable.has(host.environmentId),
  );
  const [admin] = admins;
  const sharedWith =
    overview.hosts.find((host) => host.info.standing === "member")?.info.sharedWith ?? [];
  if (admin === undefined && sharedWith.length === 0) return null;
  const stopSharing = async (other: ClusterInfo["sharedWith"][number]) => {
    if (admin === undefined) return;
    const confirmed = await (requestConfirmDialog(
      gt`Stop sharing ${{ name: overview.name }} with ${{ other: other.name }}? Members of ${{ other: other.name }} lose their access to the machines in ${{ name: overview.name }}.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await unshare({
      environmentId: admin.environmentId,
      input: { cluster: overview.cluster, with: other.cluster },
    });
    setBusy(false);
    failureToast(gt`Could not stop sharing with ${{ other: other.name }}`, commandFailure(result));
  };
  return (
    <PageSection title={gt`Invitations and sharing`}>
      <div className="mt-3 space-y-5">
        {admins.map((host) => (
          <div key={host.environmentId} className="space-y-1">
            {admins.length > 1 ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Made on <Var>{host.label}</Var>
                </T>
              </p>
            ) : null}
            <OpenInvitations environmentId={host.environmentId} cluster={host.info} canRevoke />
          </div>
        ))}
        <ClusterGroup
          title={gt`Shared with`}
          action={
            admin === undefined ? null : (
              <div className="flex flex-wrap gap-2">
                <InviteAction
                  environmentId={admin.environmentId}
                  cluster={admin.info}
                  target="cluster"
                  trigger={
                    <Button size="xs" variant="outline">
                      {gt`Invite another cluster`}
                    </Button>
                  }
                />
                <ShareAction environmentId={admin.environmentId} cluster={admin.info} />
              </div>
            )
          }
        >
          {sharedWith.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Not shared. Sharing lets another cluster's members in to every machine in this one,
                and gives this cluster no access to theirs.
              </T>
            </p>
          ) : (
            <ul className="space-y-2">
              {sharedWith.map((other) => (
                <li key={other.cluster} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 text-sm text-foreground" dir={textDirection(other.name)}>
                    {other.name}
                  </span>
                  {admin === undefined ? null : (
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={busy}
                      onClick={() => void stopSharing(other)}
                    >
                      <T>Stop sharing</T>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </ClusterGroup>
      </div>
    </PageSection>
  );
}

function HowItWorks() {
  const gt = useGT();
  const steps = [
    {
      title: gt({ context: "a step in joining a cluster" })`Invite`,
      text: gt`A member that can admit makes an invitation: a code, or a QR code for a phone. It's good for one member, for an hour.`,
    },
    {
      title: gt({ context: "a step in joining a cluster" })`Join`,
      text: gt`The new member redeems it and receives a signed membership record.`,
    },
    {
      title: gt`Word spreads`,
      text: gt`Members check in with each other every few minutes, so everyone learns about the newcomer.`,
    },
    {
      title: gt`Connections follow`,
      text: gt`Every member connects to every member that serves, with no pairing code for each.`,
    },
  ];
  return (
    <PageSection title={gt`How membership works`}>
      <ol className="mt-4 grid grid-cols-2 gap-5 sm:grid-cols-4">
        {steps.map((step, index) => (
          <li key={step.title} className="text-sm">
            <span
              aria-hidden
              className="mb-2.5 grid size-6.5 place-items-center rounded-full border border-border text-xs font-semibold"
            >
              {index + 1}
            </span>
            <b className="mb-1 block font-semibold text-foreground">{step.title}</b>
            <span className="block leading-snug text-muted-foreground">{step.text}</span>
          </li>
        ))}
      </ol>
      <p className="mt-6 max-w-[62ch] rounded-lg bg-primary/10 p-4 text-sm leading-normal text-foreground">
        <T>
          <b className="font-semibold">Nothing here needs renewing by hand.</b> A connection lasts
          30 days past its last use and extends itself while in use. If one lapses, the member asks
          for a new one using its membership. Leaving or being removed ends a member's connections
          as the others hear of it.
        </T>
      </p>
    </PageSection>
  );
}

function OutsidersSection({
  overview,
  admin,
}: {
  readonly overview: ClusterOverview;
  readonly admin: ClusterOverview["hosts"][number] | undefined;
}) {
  const gt = useGT();
  const outsiders = clusterOutsiders(overview);
  if (outsiders.length === 0) return null;
  return (
    <PageSection
      title={gt`Linked but not in ${{ name: overview.name }}`}
      description={gt`These still work the old way. Invite them to bring them under the cluster.`}
    >
      <ul className="mt-3">
        {outsiders.map((outsider) => (
          <OutsiderRow
            key={outsider.environmentId}
            outsider={outsider}
            overview={overview}
            admin={admin}
          />
        ))}
      </ul>
    </PageSection>
  );
}

function OutsiderRow({
  outsider,
  overview,
  admin,
}: {
  readonly outsider: ClusterOutsider;
  readonly overview: ClusterOverview;
  readonly admin: ClusterOverview["hosts"][number] | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <li className="flex items-center justify-between gap-4 border-b border-border py-3">
      <div className="min-w-0">
        <b className="font-semibold text-foreground" dir={textDirection(outsider.label)}>
          {outsider.label}
        </b>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {clusterOutsiderText(outsider, m)}
        </span>
      </div>
      {admin === undefined ? null : (
        <InviteAction
          environmentId={admin.environmentId}
          cluster={{ cluster: overview.cluster, name: overview.name }}
          target="server"
          trigger={
            <Button size="sm" variant="outline">
              {gt({ context: "verb, invites a machine to a cluster" })`Invite`}
            </Button>
          }
        />
      )}
    </li>
  );
}
