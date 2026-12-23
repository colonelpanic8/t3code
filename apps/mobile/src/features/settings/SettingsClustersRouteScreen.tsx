import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import {
  type ClusterOutsider,
  type ClusterOverview,
  type ClusterOverviewMember,
  type ClusterReachCell,
  type ClusterInviteTarget,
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
import { T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useCallback, useState } from "react";
import { AppState, Pressable, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { deviceClusters } from "../../state/clusters";
import { environmentClusters, useClusterHosts } from "../../state/environmentClusters";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type ClusterActionHost,
  ClusterNotes,
  CreateSheet,
  formatEpochMillis,
  formatTime,
  GroupHeading,
  InviteSheet,
  JoinSheet,
  Note,
  OfferingSheet,
  OpenInvitations,
  ShareSheet,
  accessLabel,
  useCommandFailure,
} from "../connection/ClusterSheets";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

type OpenSheet =
  | { readonly kind: "join" }
  | { readonly kind: "create" }
  | {
      readonly kind: "invite";
      readonly environmentId: EnvironmentId;
      readonly cluster: Pick<ClusterInfo, "cluster" | "name">;
      readonly target: ClusterInviteTarget;
    }
  | { readonly kind: "share"; readonly environmentId: EnvironmentId; readonly cluster: ClusterInfo }
  | {
      readonly kind: "offering";
      readonly environmentId: EnvironmentId;
      readonly cluster: ClusterId;
    };

type Open = (sheet: OpenSheet) => void;
type Host = ClusterOverview["hosts"][number];

const fromEpoch = (seconds: number) => formatEpochMillis(seconds * 1_000);
const relativeEpoch = (seconds: number, m: ReturnType<typeof useMessages>) =>
  formatRelativeTimeLabel(new Date(seconds * 1_000).toISOString(), m, Date.now());

/** The trust clusters this device and the connected environments are in, one at a time. */
export function SettingsClustersRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const device = useAtomValue(deviceClusters.stateValueAtom);
  const hosts = useClusterHosts();
  const ids = hosts.map((host) => host.environmentId).join("\n");
  const states = useAtomValue(environmentClusters.sources(ids));
  // Members join, leave and report from other machines, which nothing pushes here.
  useFocusEffect(
    useCallback(() => {
      const askAgain = () => {
        for (const id of ids.split("\n").filter((each) => each !== "")) {
          const atom = environmentClusters.list({
            environmentId: id as EnvironmentId,
            input: {},
          });
          if (!appAtomRegistry.get(atom).waiting) appAtomRegistry.refresh(atom);
        }
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [ids]),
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
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  const current = overviews.find((overview) => overview.cluster === picked) ?? overviews[0];
  const loading =
    !device.ready || states.some((state) => state.clusters === undefined && !state.failed);
  const offering =
    sheet?.kind === "offering"
      ? sources
          .find((source) => source.environmentId === sheet.environmentId)
          ?.clusters.find((info) => info.cluster === sheet.cluster)
      : undefined;
  const close = () => setSheet(null);

  return (
    <SettingsScreen title={gt`Clusters`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text className="px-1 text-sm text-foreground-muted">
          <T>
            A cluster is a group of your machines and devices that trust each other. Membership
            doesn't expire. Every connection inside a cluster is made from it and renews itself.
          </T>
        </Text>
        <View
          className="flex-row flex-wrap gap-2"
          accessibilityRole="tablist"
          accessibilityLabel={gt`Clusters this device is in`}
        >
          {overviews.map((overview) => {
            const selected = overview.cluster === current?.cluster;
            return (
              <Pressable
                key={overview.cluster}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => setPicked(overview.cluster)}
                className={cn(
                  "min-h-10 justify-center rounded-full border px-4 active:opacity-70",
                  selected ? "border-foreground bg-foreground" : "border-border",
                )}
              >
                <Text
                  className={cn(
                    "text-sm font-t3-medium",
                    selected ? "text-screen" : "text-foreground",
                  )}
                >
                  {overview.name}
                </Text>
              </Pressable>
            );
          })}
          <Button
            label={gt`Join a cluster`}
            size="compact"
            tone="text"
            onPress={() => setSheet({ kind: "join" })}
          />
          {manageable.length > 0 ? (
            <Button
              label={gt`Create a cluster`}
              size="compact"
              tone="text"
              onPress={() => setSheet({ kind: "create" })}
            />
          ) : null}
        </View>
        {current === undefined ? (
          <Text className="px-1 text-sm text-foreground-muted" accessibilityLiveRegion="polite">
            {loading ? (
              <T>Loading clusters…</T>
            ) : (
              <T>
                This device isn't in a cluster yet. Join one with an invitation, or create one on a
                machine you manage.
              </T>
            )}
          </Text>
        ) : (
          <ClusterView
            key={current.cluster}
            overview={current}
            manageable={new Set(manageable.map((host) => host.environmentId))}
            onOpen={setSheet}
          />
        )}
      </ScrollView>
      {sheet?.kind === "join" ? (
        <JoinSheet hosts={manageable} onClose={close} />
      ) : sheet?.kind === "create" ? (
        <CreateSheet hosts={manageable} onClose={close} />
      ) : sheet?.kind === "invite" ? (
        <InviteSheet
          environmentId={sheet.environmentId}
          cluster={sheet.cluster}
          target={sheet.target}
          onClose={close}
        />
      ) : sheet?.kind === "share" ? (
        <ShareSheet environmentId={sheet.environmentId} cluster={sheet.cluster} onClose={close} />
      ) : sheet?.kind === "offering" && offering !== undefined ? (
        <OfferingSheet
          // Another client's change replaces the draft rather than being saved over.
          key={(offering.urls ?? []).join("\n")}
          environmentId={sheet.environmentId}
          cluster={offering}
          onClose={close}
        />
      ) : null}
    </SettingsScreen>
  );
}

/** The connected environment that invites and removes for this app, when there is one. */
const adminHostOf = (overview: ClusterOverview, manageable: ReadonlySet<EnvironmentId>) =>
  overview.hosts.find(
    (host) =>
      host.info.standing === "member" && host.info.canAdmit && manageable.has(host.environmentId),
  );

function ClusterView(props: {
  readonly overview: ClusterOverview;
  readonly manageable: ReadonlySet<EnvironmentId>;
  readonly onOpen: Open;
}) {
  const { overview, manageable, onOpen } = props;
  const gt = useGT();
  const m = useMessages();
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
  const facts = [
    { label: gt`Members`, value: clusterMemberCountText(overview, m) },
    ...(creator === undefined
      ? []
      : [
          {
            label: gt`Started on`,
            value: gt`${{ machine: creator.label }}, ${{ date: formatTime(creator.info.joinedAt) }}`,
          },
        ]),
    ...(deviceStanding === "member" && overview.device !== undefined
      ? [
          {
            label: gt`This device joined`,
            value: formatEpochMillis(overview.device.joinedAt),
          },
        ]
      : []),
    ...(offer === undefined
      ? []
      : [
          {
            label: gt`Agents on members may`,
            value: offers.size === 1 ? accessLabel(offer, m) : gt`Varies by member`,
          },
        ]),
  ];

  return (
    <View className="gap-6">
      <View className="gap-3">
        <Text className="px-1 text-3xl font-t3-bold text-foreground">{overview.name}</Text>
        <SettingsSection>
          {facts.map((fact, index) => (
            <View
              key={fact.label}
              className={cn(
                "flex-row items-start justify-between gap-4 px-4 py-3",
                index > 0 && "border-t border-border-subtle",
              )}
            >
              <Text className="text-sm text-foreground-muted">{fact.label}</Text>
              <Text className="min-w-0 shrink text-right text-sm font-t3-medium text-foreground">
                {fact.value}
              </Text>
            </View>
          ))}
        </SettingsSection>
        {admin === undefined ? null : (
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={gt`Invite a machine`}
                tone="primary"
                fullWidth
                onPress={() =>
                  onOpen({
                    kind: "invite",
                    environmentId: admin.environmentId,
                    cluster: admin.info,
                    target: "server",
                  })
                }
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Invite a device`}
                fullWidth
                onPress={() =>
                  onOpen({
                    kind: "invite",
                    environmentId: admin.environmentId,
                    cluster: admin.info,
                    target: "client",
                  })
                }
              />
            </View>
          </View>
        )}
        {ended ? (
          <Text className="px-1 text-sm text-danger-foreground">
            <T>
              This device and the environments you manage are no longer in this cluster. Remove it
              from each of them under Members.
            </T>
          </Text>
        ) : admin === undefined ? (
          <Note>
            <T>
              To invite or remove members, connect this app to a member that can admit and that you
              manage.
            </T>
          </Note>
        ) : null}
      </View>
      <ReachSection overview={overview} />
      <MembersSection overview={overview} admin={admin} manageable={manageable} onOpen={onOpen} />
      <InvitationsSection overview={overview} manageable={manageable} onOpen={onOpen} />
      <HowItWorks />
      <OutsidersSection overview={overview} admin={admin} onOpen={onOpen} />
    </View>
  );
}

function PageSection(props: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <View className="gap-1 px-1">
        <Text accessibilityRole="header" className="text-base font-t3-bold text-foreground">
          {props.title}
        </Text>
        {props.description === undefined ? null : (
          <Text className="text-sm text-foreground-muted">{props.description}</Text>
        )}
      </View>
      {props.children}
    </View>
  );
}

const MARK_CLASSNAME: Record<ClusterReachKind | "self", string> = {
  cluster: "rounded-full bg-primary",
  fleet: "rounded-full border-2 border-foreground-muted",
  manual: "rounded-[3px] border-2 border-foreground",
  waiting: "rounded-full border-2 border-dotted border-warning-foreground",
  unknown: "rounded-full border border-dashed border-foreground-tertiary",
  self: "h-0.5 w-3.5 bg-border",
};

function Mark(props: { readonly kind: ClusterReachKind | "self"; readonly small?: boolean }) {
  return (
    <View
      accessible={false}
      importantForAccessibility="no"
      className={cn(
        props.kind === "self" ? null : props.small ? "size-3" : "size-4",
        MARK_CLASSNAME[props.kind],
      )}
    />
  );
}

const memberName = (member: ClusterOverviewMember, thisDevice: string) =>
  member.isDevice ? thisDevice : member.label;

function useKindWord() {
  const gt = useGT();
  return (member: ClusterOverviewMember) =>
    member.kind === "server"
      ? gt({ context: "a cluster member that hosts an environment" })`Machine`
      : gt({ context: "a cluster member that runs the app" })`Device`;
}

function ReachSection({ overview }: { readonly overview: ClusterOverview }) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const sync = useAtomCommand(environmentClusters.sync, { reportFailure: false });
  const syncDevice = useAtomCommand(deviceClusters.sync, { reportFailure: false });
  const [syncing, setSyncing] = useState(false);
  const grid = clusterReachGrid(overview);
  const deviceRow = grid.rows.findIndex((row) => row.isDevice);
  const [whole, setWhole] = useState(deviceRow < 0);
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
    const failures = results.flatMap((result) => commandFailure(result) ?? []);
    if (failures.length > 0) {
      Dialog.alert(gt`Could not sync ${{ name: overview.name }}`, failures.join("\n"));
    }
  };
  const empty = grid.rows.length === 0 || grid.columns.length === 0;

  return (
    <PageSection
      title={gt`Who reaches whom`}
      description={
        whole
          ? gt`Each row is a member reaching out. Each column is a member that serves. A device reaches but never serves.`
          : gt`How this device reaches each member that serves.`
      }
    >
      {empty ? (
        <Note>
          <T>No member serves yet, so there is nothing to reach.</T>
        </Note>
      ) : whole ? (
        <WholeGrid grid={grid} />
      ) : (
        <SettingsSection>
          {grid.columns.map((column, index) => {
            const cell = grid.cells[deviceRow]![index]!;
            return cell.kind === "self" ? null : (
              <ReachRow
                key={column.key}
                separated={index > 0}
                row={grid.rows[deviceRow]!}
                column={column}
                cell={cell}
              />
            );
          })}
        </SettingsSection>
      )}
      <View className="flex-row flex-wrap gap-2">
        {deviceRow < 0 || empty ? null : (
          <Button
            label={whole ? gt`Show this device only` : gt`Show the whole grid`}
            size="compact"
            onPress={() => setWhole((value) => !value)}
          />
        )}
        <Button
          label={gt`Sync now`}
          size="compact"
          loading={syncing}
          onPress={() => void syncNow()}
        />
      </View>
      <View className="gap-2.5 px-1 pt-1">
        {legend.map((kind) => {
          const text = clusterReachKindText(kind, m);
          return (
            <View key={kind} className="flex-row items-start gap-2.5">
              <View className="w-4 items-center pt-0.5">
                <Mark kind={kind} small />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-t3-bold text-foreground">{text.label}</Text>
                <Note>{text.description}</Note>
              </View>
            </View>
          );
        })}
      </View>
    </PageSection>
  );
}

/** One member reaching another, opening the details of how. */
function ReachRow(props: {
  readonly row: ClusterOverviewMember;
  readonly column: ClusterOverviewMember;
  readonly cell: Exclude<ClusterReachCell, { readonly kind: "self" }>;
  readonly separated: boolean;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const text = clusterReachKindText(props.cell.kind, m);
  return (
    <View className={props.separated ? "border-t border-border-subtle" : undefined}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${props.column.label}: ${text.label}`}
        onPress={() => setOpen((value) => !value)}
        className="flex-row items-center gap-3 px-4 py-3 active:opacity-70"
      >
        <View className="w-4 items-center">
          <Mark kind={props.cell.kind} />
        </View>
        <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
          {props.column.label}
        </Text>
        <Text className="text-xs text-foreground-muted">{text.label}</Text>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {open ? (
        <View className="px-4 pb-3">
          <ReachDetail row={props.row} column={props.column} cell={props.cell} />
        </View>
      ) : null}
    </View>
  );
}

function WholeGrid({ grid }: { readonly grid: ReturnType<typeof clusterReachGrid> }) {
  const gt = useGT();
  const m = useMessages();
  const kindWord = useKindWord();
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const shownCell = selected === null ? undefined : grid.cells[selected.row]?.[selected.column];
  return (
    <View className="gap-3">
      <HorizontalScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View className="gap-1.5">
          <View className="flex-row gap-1.5">
            <View className="w-28" />
            {grid.columns.map((column) => (
              <Text
                key={column.key}
                numberOfLines={1}
                className="w-11 text-center text-xs text-foreground-muted"
              >
                {column.label}
              </Text>
            ))}
          </View>
          {grid.rows.map((row, rowIndex) => (
            <View key={row.key} className="flex-row items-center gap-1.5">
              <View className="w-28 pe-1">
                <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                  {row.isDevice ? gt`This device` : row.label}
                </Text>
                <Text className="text-xs text-foreground-muted">{kindWord(row)}</Text>
              </View>
              {grid.columns.map((column, columnIndex) => {
                const cell = grid.cells[rowIndex]![columnIndex]!;
                if (cell.kind === "self") {
                  return (
                    <View
                      key={column.key}
                      accessibilityLabel={gt`${{ member: column.label }} itself`}
                      className="size-11 items-center justify-center rounded-lg border border-dashed border-border opacity-50"
                    >
                      <Mark kind="self" />
                    </View>
                  );
                }
                const pressed = selected?.row === rowIndex && selected.column === columnIndex;
                return (
                  <Pressable
                    key={column.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected: pressed }}
                    accessibilityLabel={gt`${{ from: memberName(row, gt`This device`) }} reaches ${{ to: column.label }}: ${{ kind: clusterReachKindText(cell.kind, m).label }}`}
                    onPress={() => setSelected({ row: rowIndex, column: columnIndex })}
                    className={cn(
                      "size-11 items-center justify-center rounded-lg border active:opacity-70",
                      pressed
                        ? "border-foreground"
                        : row.isDevice
                          ? "border-primary"
                          : "border-border",
                    )}
                  >
                    <Mark kind={cell.kind} />
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </HorizontalScrollView>
      {selected === null || shownCell === undefined || shownCell.kind === "self" ? (
        <Note>
          <T>Tap a cell to see how one member reaches another.</T>
        </Note>
      ) : (
        <SettingsSection>
          <View className="p-4" accessibilityLiveRegion="polite">
            <ReachDetail
              row={grid.rows[selected.row]!}
              column={grid.columns[selected.column]!}
              cell={shownCell}
              heading
            />
          </View>
        </SettingsSection>
      )}
    </View>
  );
}

function ReachDetail(props: {
  readonly row: ClusterOverviewMember;
  readonly column: ClusterOverviewMember;
  readonly cell: Exclude<ClusterReachCell, { readonly kind: "self" }>;
  readonly heading?: boolean;
}) {
  const { row, column, cell } = props;
  const gt = useGT();
  const m = useMessages();
  const text = clusterReachKindText(cell.kind, m);
  const reach = cell.reach;
  const facts = [
    ...(reach?.failing ? [{ label: gt`Last attempt`, value: gt`Failed`, danger: true }] : []),
    ...(reach?.usedAt === undefined
      ? []
      : [{ label: gt`Last used`, value: fromEpoch(reach.usedAt), danger: false }]),
    ...(reach?.expiresAt === undefined
      ? []
      : [{ label: gt`Lasts until`, value: fromEpoch(reach.expiresAt), danger: false }]),
    ...(row.kind === "server" && row.access !== undefined
      ? [{ label: gt`Agents may`, value: accessLabel(row.access, m), danger: false }]
      : []),
    ...(cell.report === undefined
      ? []
      : [
          {
            label: gt`Reported`,
            value: row.isDevice ? gt`Now` : relativeEpoch(cell.report.heardAt, m),
            danger: false,
          },
        ]),
  ];
  return (
    <View className="gap-2">
      {props.heading ? (
        <>
          <Text className="text-base font-t3-bold text-foreground">
            <T>
              <Var>{memberName(row, gt`This device`)}</Var> reaches <Var>{column.label}</Var>
            </T>
          </Text>
          <View className="flex-row items-center gap-2">
            <Mark kind={cell.kind} small />
            <Text className="text-sm font-t3-bold text-foreground">{text.label}</Text>
          </View>
        </>
      ) : null}
      <Text className="text-sm text-foreground-muted">{text.detail}</Text>
      {facts.map((fact) => (
        <View key={fact.label} className="flex-row gap-3">
          <Text className="w-24 text-xs text-foreground-muted">{fact.label}</Text>
          <Text
            className={cn(
              "min-w-0 flex-1 text-xs",
              fact.danger ? "text-danger-foreground" : "text-foreground",
            )}
          >
            {fact.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function MembersSection(props: {
  readonly overview: ClusterOverview;
  readonly admin: Host | undefined;
  readonly manageable: ReadonlySet<EnvironmentId>;
  readonly onOpen: Open;
}) {
  const { overview, admin } = props;
  const gt = useGT();
  return (
    <PageSection
      title={gt({ context: "heading, the members of a cluster" })`Members`}
      description={gt`What each member does in ${{ name: overview.name }}. Only members that can admit may invite or remove others.`}
    >
      <SettingsSection>
        {overview.members.map((member, index) => (
          <MemberRow
            key={member.key}
            separated={index > 0}
            overview={overview}
            member={member}
            manageable={props.manageable}
            onOpen={props.onOpen}
            {...(admin !== undefined &&
            !member.isDevice &&
            member.environmentId !== admin.environmentId
              ? { admin }
              : {})}
          />
        ))}
      </SettingsSection>
    </PageSection>
  );
}

function MemberRow(props: {
  readonly overview: ClusterOverview;
  readonly member: ClusterOverviewMember;
  readonly manageable: ReadonlySet<EnvironmentId>;
  readonly separated: boolean;
  readonly onOpen: Open;
  /** Set when this member can be removed through it. */
  readonly admin?: Host;
}) {
  const { overview, member, admin } = props;
  const gt = useGT();
  const m = useMessages();
  const kindWord = useKindWord();
  const commandFailure = useCommandFailure();
  const removeMember = useAtomCommand(environmentClusters.removeMember, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const host =
    member.host !== undefined && props.manageable.has(member.host.environmentId)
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
        : gt`This device, joined ${{ date: formatEpochMillis(overview.device.joinedAt) }}`
    : member.host?.info.holdsCreatingKey
      ? gt`Started the cluster, ${{ date: formatTime(member.host.info.joinedAt) }}`
      : report === undefined
        ? gt`Hasn't reported`
        : gt`Last heard ${{ time: relativeEpoch(report.heardAt, m) }} ago`;
  const canOpen = member.isDevice || host !== undefined || admin !== undefined;
  const confirmRemove = () => {
    if (admin === undefined) return;
    const remove = (distrust: boolean) =>
      void removeMember({
        environmentId: admin.environmentId,
        input: { cluster: overview.cluster, member: member.key, distrust },
      }).then((result) => {
        const description = commandFailure(result);
        if (description !== null) {
          Dialog.alert(gt`Could not remove ${{ label: member.label }}`, description);
        }
      });
    Dialog.alert(
      gt`Remove ${{ label: member.label }} from ${{ name: overview.name }}?`,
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
        accessibilityLabel={`${member.label}, ${kindWord(member)}`}
        accessibilityState={{ expanded: open, disabled: !canOpen }}
        disabled={!canOpen}
        onPress={() => setOpen((value) => !value)}
        className="flex-row items-start gap-3 p-4 active:opacity-70"
      >
        <View className="pt-0.5">
          <SymbolView
            name={member.kind === "server" ? "desktopcomputer" : "iphone"}
            size={16}
            tintColorClassName="accent-foreground-muted"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1.5">
          <View>
            <Text className="text-base font-t3-bold text-foreground" numberOfLines={1}>
              {member.label}
            </Text>
            <Text
              className={cn(
                "text-xs",
                status?.tone === "problem"
                  ? "text-danger-foreground"
                  : report === undefined && !member.isDevice
                    ? "text-warning-foreground"
                    : "text-foreground-muted",
              )}
            >
              {`${kindWord(member)}. ${when}`}
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-1.5">
            {clusterRoleWords(member, m).map(({ role, text }) => (
              <View
                key={role}
                className={cn(
                  "rounded-full border px-2 py-0.5",
                  role === "admit" ? "border-primary" : "border-border",
                )}
              >
                <Text
                  className={cn(
                    "text-xs font-t3-medium",
                    role === "admit" ? "text-primary" : "text-foreground",
                  )}
                >
                  {text}
                </Text>
              </View>
            ))}
          </View>
        </View>
        {canOpen ? (
          <SymbolView
            name={open ? "chevron.down" : "chevron.right"}
            size={14}
            tintColorClassName="accent-chevron"
          />
        ) : null}
      </Pressable>
      {open ? (
        <View className="gap-3 px-4 pb-4">
          {member.isDevice && overview.device !== undefined ? (
            <DeviceMembership overview={overview} />
          ) : null}
          {host !== undefined ? <HostMembership host={host} onOpen={props.onOpen} /> : null}
          {admin !== undefined ? (
            <View className="flex-row">
              <Button
                label={gt({ context: "verb, removes a member from a cluster" })`Remove`}
                accessibilityLabel={gt`Remove ${{ label: member.label }}`}
                size="compact"
                tone="danger"
                onPress={confirmRemove}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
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
    const description = commandFailure(await sync(overview.cluster));
    setBusy(null);
    if (description !== null) Dialog.alert(gt`Could not sync ${{ name }}`, description);
  };
  const leaveCluster = async () => {
    setBusy("leave");
    const description = commandFailure(await leave(overview.cluster));
    setBusy(null);
    if (description !== null) {
      Dialog.alert(
        ended ? gt`Could not remove ${{ name }}` : gt`Could not leave ${{ name }}`,
        description,
      );
    }
  };
  const status = overview.device === undefined ? null : clusterStatus(overview.device, m);
  return (
    <View className="flex-row flex-wrap gap-2">
      {status === null ? null : (
        <View className="w-full">
          <Note {...(status.tone === "problem" ? { tone: "danger" as const } : {})}>
            {status.text}
          </Note>
        </View>
      )}
      {ended ? null : (
        <Button
          label={gt`Sync this device`}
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
            : gt`Leave with this device`
        }
        size="compact"
        tone="danger"
        loading={busy === "leave"}
        disabled={busy !== null}
        onPress={() =>
          void Dialog.confirm({
            title: ended ? gt`Remove ${{ name }}?` : gt`Leave ${{ name }}?`,
            message: ended
              ? gt`The machines it added are removed from this app too.`
              : gt`This device is signed out of its machines, and the ones it added are removed from this app.`,
            confirmText: ended
              ? gt({ context: "verb, removes an ended cluster from this app" })`Remove`
              : gt({ context: "verb, leaves a cluster" })`Leave`,
            destructive: true,
            onConfirm: () => void leaveCluster(),
          })
        }
      />
    </View>
  );
}

/** A connected environment's membership: what it offers, and taking it out. */
function HostMembership({ host, onOpen }: { readonly host: Host; readonly onOpen: Open }) {
  const gt = useGT();
  const m = useMessages();
  const commandFailure = useCommandFailure();
  const leave = useAtomCommand(environmentClusters.leave, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const cluster = host.info;
  const member = cluster.standing === "member";
  const leaveCluster = async () => {
    setBusy(true);
    const description = commandFailure(
      await leave({ environmentId: host.environmentId, input: { cluster: cluster.cluster } }),
    );
    setBusy(false);
    if (description !== null) {
      Dialog.alert(gt`Could not leave ${{ name: cluster.name }}`, description);
    }
  };
  return (
    <View className="gap-3">
      <ClusterNotes cluster={cluster} canManage />
      {member ? (
        <View className="gap-1">
          <GroupHeading>{gt`What this environment offers`}</GroupHeading>
          <Note>
            {gt`What members' agents may do here: ${{ access: accessLabel(cluster.offer, m) }}`}
          </Note>
          <Note>
            {cluster.urls === undefined ? (
              <T>
                The environment announces the addresses its server finds, preferring its Tailscale
                HTTPS name.
              </T>
            ) : (
              gt`Addresses members reach it at: ${{ addresses: cluster.urls.join(", ") }}`
            )}
          </Note>
        </View>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {member && !cluster.managed ? (
          <Button
            label={gt`Change what it offers`}
            size="compact"
            disabled={busy}
            onPress={() =>
              onOpen({
                kind: "offering",
                environmentId: host.environmentId,
                cluster: cluster.cluster,
              })
            }
          />
        ) : null}
        <Button
          label={
            member
              ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
              : gt({ context: "verb, clears a cluster the environment was removed from" })`Remove`
          }
          size="compact"
          tone="danger"
          loading={busy}
          disabled={cluster.managed}
          onPress={() =>
            void Dialog.confirm({
              title: member
                ? gt`Take ${{ environment: host.label }} out of ${{ name: cluster.name }}?`
                : gt`Remove ${{ name: cluster.name }} from ${{ environment: host.label }}?`,
              ...(member
                ? {
                    message: gt`Members lose their access to it and it loses its access to them. The members it invited stay.`,
                  }
                : {}),
              confirmText: member
                ? gt({ context: "verb, takes an environment out of a cluster" })`Leave cluster`
                : gt({
                    context: "verb, clears a cluster the environment was removed from",
                  })`Remove`,
              destructive: true,
              onConfirm: () => void leaveCluster(),
            })
          }
        />
      </View>
    </View>
  );
}

/** Open invitations and shares, for the environments here that may admit. */
function InvitationsSection(props: {
  readonly overview: ClusterOverview;
  readonly manageable: ReadonlySet<EnvironmentId>;
  readonly onOpen: Open;
}) {
  const { overview, manageable, onOpen } = props;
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
  const stopSharing = (other: ClusterInfo["sharedWith"][number]) => {
    if (admin === undefined) return;
    void Dialog.confirm({
      title: gt`Stop sharing ${{ name: overview.name }} with ${{ other: other.name }}?`,
      message: gt`Members of ${{ other: other.name }} lose their access to the machines in ${{ name: overview.name }}.`,
      confirmText: gt`Stop sharing`,
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void unshare({
          environmentId: admin.environmentId,
          input: { cluster: overview.cluster, with: other.cluster },
        }).then((result) => {
          setBusy(false);
          const description = commandFailure(result);
          if (description !== null) {
            Dialog.alert(gt`Could not stop sharing with ${{ other: other.name }}`, description);
          }
        });
      },
    });
  };
  return (
    <PageSection title={gt`Invitations and sharing`}>
      <SettingsSection>
        <View className="gap-5 p-4">
          {admins.map((host) => (
            <View key={host.environmentId} className="gap-1">
              {admins.length > 1 ? (
                <Note>
                  <T>
                    Made on <Var>{host.label}</Var>
                  </T>
                </Note>
              ) : null}
              <OpenInvitations environmentId={host.environmentId} cluster={host.info} canRevoke />
            </View>
          ))}
          <View className="gap-2.5">
            <GroupHeading>{gt`Shared with`}</GroupHeading>
            {sharedWith.length === 0 ? (
              <Note>
                <T>
                  Not shared. Sharing lets another cluster's members in to every machine in this
                  one, and gives this cluster no access to theirs.
                </T>
              </Note>
            ) : (
              sharedWith.map((other) => (
                <View key={other.cluster} className="flex-row items-center gap-3">
                  <Text className="min-w-0 flex-1 text-sm text-foreground">{other.name}</Text>
                  {admin === undefined ? null : (
                    <Button
                      label={gt`Stop sharing`}
                      size="compact"
                      tone="danger"
                      disabled={busy}
                      onPress={() => stopSharing(other)}
                    />
                  )}
                </View>
              ))
            )}
            {admin === undefined ? null : (
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={gt`Invite another cluster`}
                  size="compact"
                  onPress={() =>
                    onOpen({
                      kind: "invite",
                      environmentId: admin.environmentId,
                      cluster: admin.info,
                      target: "cluster",
                    })
                  }
                />
                <Button
                  label={gt`Share with another cluster`}
                  size="compact"
                  onPress={() =>
                    onOpen({
                      kind: "share",
                      environmentId: admin.environmentId,
                      cluster: admin.info,
                    })
                  }
                />
              </View>
            )}
          </View>
        </View>
      </SettingsSection>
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
      <SettingsSection>
        {steps.map((step, index) => (
          <View
            key={step.title}
            className={cn(
              "flex-row items-start gap-3 px-4 py-3",
              index > 0 && "border-t border-border-subtle",
            )}
          >
            <View className="size-6 items-center justify-center rounded-full border border-border">
              <Text className="text-xs font-t3-bold text-foreground">{`${index + 1}`}</Text>
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-bold text-foreground">{step.title}</Text>
              <Text className="text-sm text-foreground-muted">{step.text}</Text>
            </View>
          </View>
        ))}
      </SettingsSection>
      <View className="rounded-2xl bg-primary/10 p-4">
        <Text className="text-sm text-foreground">
          <T>
            <Text className="font-t3-bold">Nothing here needs renewing by hand.</Text> A connection
            lasts 30 days past its last use and extends itself while in use. If one lapses, the
            member asks for a new one using its membership. Leaving or being removed ends a member's
            connections as the others hear of it.
          </T>
        </Text>
      </View>
    </PageSection>
  );
}

function OutsidersSection(props: {
  readonly overview: ClusterOverview;
  readonly admin: Host | undefined;
  readonly onOpen: Open;
}) {
  const { overview, admin } = props;
  const gt = useGT();
  const outsiders = clusterOutsiders(overview);
  if (outsiders.length === 0) return null;
  return (
    <PageSection
      title={gt`Linked but not in ${{ name: overview.name }}`}
      description={gt`These still work the old way. Invite them to bring them under the cluster.`}
    >
      <SettingsSection>
        {outsiders.map((outsider, index) => (
          <OutsiderRow
            key={outsider.environmentId}
            separated={index > 0}
            outsider={outsider}
            {...(admin === undefined
              ? {}
              : {
                  onInvite: () =>
                    props.onOpen({
                      kind: "invite",
                      environmentId: admin.environmentId,
                      cluster: { cluster: overview.cluster, name: overview.name },
                      target: "server",
                    }),
                })}
          />
        ))}
      </SettingsSection>
    </PageSection>
  );
}

function OutsiderRow(props: {
  readonly outsider: ClusterOutsider;
  readonly separated: boolean;
  readonly onInvite?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <View
      className={cn(
        "flex-row items-center gap-3 p-4",
        props.separated && "border-t border-border-subtle",
      )}
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
          {props.outsider.label}
        </Text>
        <Note>{clusterOutsiderText(props.outsider, m)}</Note>
      </View>
      {props.onInvite === undefined ? null : (
        <Button
          label={gt({ context: "verb, invites a machine to a cluster" })`Invite`}
          accessibilityLabel={gt`Invite ${{ label: props.outsider.label }}`}
          size="compact"
          onPress={props.onInvite}
        />
      )}
    </View>
  );
}
