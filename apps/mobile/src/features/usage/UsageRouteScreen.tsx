import { useEnvironmentSymbol } from "../../state/environmentSymbol";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ChatGptUsageSummary } from "./ChatGptUsageSummary";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { USAGE_CONTRACT_VERSION, type UsageProviderKind } from "@t3tools/contracts/usage";
import { type RouteProp, useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import { toggleUsageProvider } from "@t3tools/client-runtime/state/usage";
import {
  updatingProvidersLabel,
  usageEnvironmentProgress,
  usageProgress,
} from "@t3tools/client-runtime/state/usage-progress";
import {
  DEFAULT_USAGE_VIEW,
  USAGE_CHART_DIMENSIONS,
  USAGE_DAY_GROUPINGS,
  USAGE_DIMENSION_NAMES,
  USAGE_GROUPING_NAMES,
  buildUsageChartSeries,
  formatUsagePeriodShort,
  usageSeriesLabels,
  usageTableView,
  withoutChartProviders,
  type UsageChartDimension,
  type UsageChartSeries,
  type UsageLabelContext,
} from "@t3tools/client-runtime/usage-view";
import {
  isCompatibleUsageContractVersion,
  isModelCostUnknown,
  splitOutputTokens,
  type MergedUsage,
} from "@t3tools/shared/usageMerge";
import {
  enumeratePeriods,
  type UsagePivotMetric,
  type UsageTimeGrouping,
} from "@t3tools/shared/usagePivot";
import {
  USAGE_ALL_TIME_DAYS,
  enumerateHourStarts,
  formatCount,
  formatPercent,
  formatTokens,
  formatUsd,
  makeWindow,
  usageWindowDays,
} from "@t3tools/shared/usageFormat";
import {
  formatUsageContractMismatch,
  formatCacheSavings,
  usageSourceMessages,
} from "@t3tools/shared/usageFormatCopy";
import {
  msg,
  T,
  useGT,
  useLocale,
  useMessages,
  Var,
  plural,
  part,
  type Msg,
} from "gt-react-native";
import { use, useRef, useState, type ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useReduceMotionEnabled } from "../../lib/appState";
import { AppText as Text } from "../../components/ui/AppText";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { cn } from "../../lib/cn";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useUsage, type EnvironmentUsageStatus } from "../../state/usage";
import { useWrappedUnopened } from "../../state/wrapped-notice";
import { SettingsSection } from "../settings/components/SettingsSection";
import type { UsageAccessPrompt } from "@t3tools/client-runtime/state/usage-access";
import { UsageAccessCard } from "./UsageAccessCard";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { DEFAULT_BASE_FONT_SIZE } from "../../lib/appearancePreferences";
import { UsageBreakdownSection } from "./UsageBreakdownSection";
import { UsageDailyChart } from "./UsageDailyChart";
import { toggleUsageEnvironment } from "./usageEnvironmentSelection";
import { useUsageWindow } from "./useUsageWindow";
import { useRefreshLimits } from "./UsageLimitsSection";
import { UsageLimitsSection } from "./UsageLimitsPooled";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import {
  PROVIDER_LABEL,
  PROVIDER_ORDER,
  useProviderColors,
  useUsageMixColors,
  useUsageSeriesPalette,
} from "./usageProviders";
import { useUsageViewPreferences } from "./useUsageViewPreferences";

type UsageView = UsagePivotMetric | "limits";
const CHART_TITLES: {
  readonly [Grouping in UsageTimeGrouping]: { readonly [Metric in UsagePivotMetric]: string };
} = {
  hour: { tokens: msg("Hourly processed tokens"), cost: msg("Hourly cost") },
  day: { tokens: msg("Daily processed tokens"), cost: msg("Daily cost") },
  week: { tokens: msg("Weekly processed tokens"), cost: msg("Weekly cost") },
  month: { tokens: msg("Monthly processed tokens"), cost: msg("Monthly cost") },
};
const VIEW_OPTIONS = [
  { value: "cost", label: msg({ context: "usage view tab" })`Cost` },
  { value: "tokens", label: msg({ context: "usage view tab" })`Tokens` },
  { value: "limits", label: msg({ context: "usage view tab, subscription limits" })`Limits` },
] as const satisfies readonly { value: UsageView; label: string | Msg }[];

const WINDOW_OPTIONS = [
  {
    value: 1,
    label: msg({ context: "short label for the past 24 hours" })`24h`,
    accessibilityLabel: msg("Past 24 hours"),
  },
  {
    value: 7,
    label: msg({ context: "short label for the past 7 days" })`7d`,
    accessibilityLabel: msg("Past 7 days"),
  },
  {
    value: 30,
    label: msg({ context: "short label for the past 30 days" })`30d`,
    accessibilityLabel: msg("Past 30 days"),
  },
  {
    value: 90,
    label: msg({ context: "short label for the past 90 days" })`90d`,
    accessibilityLabel: msg("Past 90 days"),
  },
  {
    value: USAGE_ALL_TIME_DAYS,
    label: msg({ context: "short label for all time" })`All`,
    accessibilityLabel: msg("All time"),
  },
] as const;

const CHART_HEIGHT = 156;
const GROUPING_CONTROL_WIDTH = 192;
const WIDE_CHART_HEIGHT = 260;
// Below this the page keeps the phone's single column.
const WIDE_WIDTH = 600;
const MAX_CONTENT_WIDTH = 1080;
const providerLabel = (provider: UsageProviderKind) => PROVIDER_LABEL[provider];

export function UsageRouteScreen(props: {
  readonly workspace?: boolean;
  readonly headerTrailing?: ReactNode;
}) {
  const route = useRoute<RouteProp<{ Usage: { tab?: string } | undefined }, "Usage">>();
  return (
    <UsageScreen
      workspace={props.workspace}
      headerTrailing={props.headerTrailing}
      tabParam={route.params?.tab}
    />
  );
}

function UsageScreen(props: {
  readonly workspace?: boolean;
  readonly headerTrailing?: ReactNode;
  readonly tabParam: string | undefined;
}) {
  const gt = useGT();
  const isWrappedUnopened = useWrappedUnopened();
  const navigation = useNavigation();
  const m = useMessages();
  const viewOptions = VIEW_OPTIONS.map((option) => ({ ...option, label: m(option.label) }));
  const windowOptions = WINDOW_OPTIONS.map((option) => ({
    ...option,
    label: m(option.label),
    accessibilityLabel: m(option.accessibilityLabel),
  }));
  const insets = useSafeAreaInsets();
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const [selection, setSelection] = useState(() => ({
    params: props.tabParam,
    view: (props.tabParam === "usage" ? "cost" : "limits") as UsageView,
  }));
  if (selection.params !== props.tabParam) {
    setSelection({
      params: props.tabParam,
      view: props.tabParam === "usage" ? "cost" : "limits",
    });
  }
  const { view } = selection;
  const setView = (view: UsageView) => setSelection({ params: props.tabParam, view });
  const [measuredWidth, setWidth] = useState(0);
  // A workspace pane knows its width in the render that resizes it; measuring lags a frame.
  const width = useWorkspaceSettledContentWidth() ?? measuredWidth;
  const wide = width >= WIDE_WIDTH;
  const [windowSelection, setWindowSelection] = useUsageWindow();
  const { days: windowDays, window } = windowSelection;
  const isPast24Hours = windowDays === 1;
  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =
    useState<ReadonlySet<EnvironmentId> | null>(null);
  const [hiddenProviders, setHiddenProviders] = useState<ReadonlySet<UsageProviderKind>>(
    () => new Set(),
  );
  const { merged, environments, selectedEnvironments, isPending, refresh } = useUsage(
    window,
    selectedEnvironmentIds,
    hiddenProviders,
    !headerOnly,
  );
  const isFocused = useIsFocused();
  const limits = useRefreshLimits(
    selectedEnvironmentIds,
    isFocused && view === "limits" && !headerOnly,
  );
  const sourceMessages = usageSourceMessages(
    selectedEnvironments.flatMap((environment) => environment.summary?.sources ?? []),
    m,
  );
  const canReadDiagnostics = selectedEnvironments.some(
    (environment) => environment.canReadDiagnostics,
  );
  const accessPrompts: UsageAccessPrompt[] = selectedEnvironments.flatMap((environment) =>
    environment.accessRequests.map((request) => ({
      ...request,
      environmentId: environment.environmentId,
      environmentLabel: environment.label,
    })),
  );

  const days = usageWindowDays(
    window,
    merged.entries.map((entry) => entry.bucket.day),
  );
  const chartDays =
    isPast24Hours && window.sinceTime !== undefined && window.untilTime !== undefined
      ? enumerateHourStarts(window.sinceTime, window.untilTime)
      : days;

  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const refreshingRef = useRef(false);
  const showingLimits = view === "limits";
  const metric: UsagePivotMetric = view === "tokens" ? "tokens" : "cost";
  const usageView = useUsageViewPreferences();
  const palette = useUsageSeriesPalette();
  const [chartHiddenProviders, setChartHiddenProviders] = useState<ReadonlySet<UsageProviderKind>>(
    () => new Set(),
  );
  const grouping: UsageTimeGrouping = isPast24Hours
    ? "hour"
    : (usageView.view.timeGrouping ?? DEFAULT_USAGE_VIEW.timeGrouping);
  const periods = enumeratePeriods(chartDays, grouping);
  const chartDimensions = usageView.view.chartDimensions ?? DEFAULT_USAGE_VIEW.chartDimensions;
  const chartSeries = buildUsageChartSeries(
    merged.entries,
    chartDimensions,
    grouping,
    periods,
    metric,
    palette,
  );
  const plottedSeries = withoutChartProviders(
    chartSeries,
    merged.entries,
    chartHiddenProviders,
    grouping,
    periods,
    metric,
    palette,
  );
  const labelContext: UsageLabelContext = {
    environmentLabels: new Map(
      environments.map((environment) => [environment.environmentId, environment.label]),
    ),
    providerLabels: PROVIDER_LABEL,
    grouping,
    timeZone: window.timeZone,
    hour12: true,
    resolve: m,
  };
  const toggleChartProvider = (provider: UsageProviderKind) =>
    setChartHiddenProviders((current) => {
      const next = new Set(current);
      if (!next.delete(provider)) next.add(provider);
      return next;
    });
  const progress = usageProgress(
    selectedEnvironments,
    {
      refreshing: refreshingUsage,
      providerLabel,
    },
    m,
  );
  const selectWindow = (days: number) => {
    setWindowSelection({
      days,
      window: makeWindow(days, undefined, days === 1 ? "hour" : "day"),
    });
  };
  const refreshWindow = () => {
    if (refreshingRef.current) return;
    const nextWindow = makeWindow(windowDays, undefined, isPast24Hours ? "hour" : "day");
    if (
      nextWindow.sinceDay !== window.sinceDay ||
      nextWindow.untilDay !== window.untilDay ||
      nextWindow.sinceTime !== window.sinceTime ||
      nextWindow.untilTime !== window.untilTime
    ) {
      setWindowSelection({ days: windowDays, window: nextWindow });
    }
    refreshingRef.current = true;
    setRefreshingUsage(true);
    void refresh(nextWindow).finally(() => {
      refreshingRef.current = false;
      setRefreshingUsage(false);
    });
  };

  const chart = {
    merged,
    metric,
    series: plottedSeries,
    hasActivity: chartSeries.stack.series.length > 0,
    labelContext,
    onChartDimensionsChange: (chartDimensions: readonly UsageChartDimension[]) =>
      usageView.update({ chartDimensions }),
    onGroupingChange: (timeGrouping: (typeof USAGE_DAY_GROUPINGS)[number]) =>
      usageView.update({ timeGrouping }),
    chartHiddenProviders,
    onToggleChartProvider: toggleChartProvider,
  };

  const showEnvironmentFilter = environments.length > 0 || selectedEnvironmentIds !== null;
  const providerGroup = {
    id: "providers",
    title: gt`Providers`,
    items: [null, ...PROVIDER_ORDER].map((provider) => ({
      id: `provider:${provider ?? "all"}`,
      title: provider === null ? gt`All providers` : PROVIDER_LABEL[provider],
      selected: provider === null ? hiddenProviders.size === 0 : !hiddenProviders.has(provider),
      onPress: () => setHiddenProviders((hidden) => toggleUsageProvider(hidden, provider)),
    })),
  };
  const symbolOf = useEnvironmentSymbol();
  const filterMenu = {
    title: showingLimits ? gt`Filter usage environments` : gt`Filters`,
    icon:
      selectedEnvironmentIds === null && (showingLimits || hiddenProviders.size === 0)
        ? ("line.3.horizontal.decrease" as const)
        : ("line.3.horizontal.decrease.circle.fill" as const),
    items: [
      {
        id: "all",
        title: gt`All environments`,
        selected: selectedEnvironmentIds === null,
        onPress: () => setSelectedEnvironmentIds(null),
      },
      ...environments.map((environment) => ({
        id: `environment:${environment.environmentId}`,
        title: environment.label,
        icon: symbolOf(environment.environmentId),
        subtitle: usageEnvironmentStatus(environment, refreshingUsage, m),
        selected:
          selectedEnvironmentIds === null || selectedEnvironmentIds.has(environment.environmentId),
        onPress: () =>
          setSelectedEnvironmentIds((selected) =>
            toggleUsageEnvironment(selected, environments, environment.environmentId),
          ),
      })),
      ...(showingLimits ? [] : [providerGroup]),
    ],
  };

  return (
    <SettingsScreen
      title={gt({ context: "screen title" })`Usage`}
      menus={showEnvironmentFilter ? [filterMenu] : undefined}
      trailing={props.headerTrailing}
      workspaceRoot={props.workspace}
    >
      {headerOnly ? null : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          refreshControl={
            showingLimits || canReadDiagnostics ? (
              <RefreshControl
                refreshing={showingLimits ? limits.refreshing : refreshingUsage}
                onRefresh={showingLimits ? () => void limits.refresh() : refreshWindow}
              />
            ) : undefined
          }
        >
          <View className="w-full gap-4 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Open Wrapped 2026`}
              onPress={() =>
                (navigation as { navigate: (name: string) => void }).navigate("Wrapped")
              }
              className="flex-row items-center justify-between rounded-[24px] border-continuous bg-grouped-card px-4 py-3.5 active:opacity-80"
            >
              <View className="flex-1 gap-0.5 pr-3">
                <View className="flex-row items-center gap-1.5">
                  <Text className="text-xs font-t3-semibold text-primary-text">
                    <T>Wrapped 2026</T>
                  </Text>
                  {isWrappedUnopened ? <View className="size-2 rounded-full bg-primary" /> : null}
                </View>
                <Text className="text-base font-t3-medium text-foreground">
                  <T>See your year across connected machines</T>
                </Text>
              </View>
              <SymbolView
                name="chevron.right"
                size={13}
                tintColorClassName="accent-foreground-tertiary"
              />
            </Pressable>
            {wide ? (
              <View className="flex-row items-center gap-3">
                {showingLimits ? (
                  <View className="flex-1" />
                ) : (
                  <SegmentedControl
                    options={windowOptions}
                    selected={windowDays}
                    onSelect={selectWindow}
                    size="compact"
                    className="flex-1"
                  />
                )}
                <SegmentedControl
                  options={viewOptions}
                  selected={view}
                  onSelect={setView}
                  size="compact"
                  role="tab"
                  className="flex-1"
                />
              </View>
            ) : (
              <SegmentedControl
                options={viewOptions}
                selected={view}
                onSelect={setView}
                role="tab"
              />
            )}
            <Animated.View
              key={showingLimits ? "limits" : "usage"}
              entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)}
              className="gap-4"
            >
              {accessPrompts.length > 0 ? (
                <UsageAccessCard prompts={accessPrompts} />
              ) : showingLimits ? (
                <UsageLimitsSection
                  now={limits.now}
                  failedLabels={limits.failedLabels}
                  selectedEnvironmentIds={selectedEnvironmentIds}
                  wide={wide}
                />
              ) : (
                <>
                  {wide ? null : (
                    <SegmentedControl
                      options={windowOptions}
                      selected={windowDays}
                      onSelect={selectWindow}
                      size="compact"
                    />
                  )}
                  {hiddenProviders.has("codex") ? null : (
                    <ChatGptUsageSummary selectedEnvironmentIds={selectedEnvironmentIds} />
                  )}
                  {merged.duplicateSources.length > 0 ? (
                    <Text className="text-sm text-foreground-muted">
                      <T>
                        Counted once across environments sharing a transcript directory:{" "}
                        <Var>{merged.duplicateSources.join(", ")}</Var>
                      </T>
                    </Text>
                  ) : null}
                  {isPending ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      <T>Scanning provider transcripts…</T>
                    </Text>
                  ) : selectedEnvironments.length === 0 ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      {environments.length === 0
                        ? gt`Connect an environment to see usage.`
                        : gt`Select an environment to see usage.`}
                    </Text>
                  ) : !canReadDiagnostics ? (
                    <View className="gap-2 py-16">
                      {selectedEnvironments.map((environment) => (
                        <Text
                          key={environment.environmentId}
                          className="text-center text-base text-foreground-muted"
                        >
                          {selectedEnvironments.length > 1 ? `${environment.label}: ` : null}
                          {environment.error}
                        </Text>
                      ))}
                    </View>
                  ) : selectedEnvironments.every(
                      (environment) =>
                        environment.summary === null ||
                        merged.contractMismatches.some(
                          (mismatch) => mismatch.environmentId === environment.environmentId,
                        ),
                    ) ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      <T>
                        Usage is unavailable for the selected environments. Check their connection
                        status in the environment filter or pull to refresh.
                      </T>
                    </Text>
                  ) : hiddenProviders.size > 0 &&
                    merged.providers.length === 0 &&
                    sourceMessages.length === 0 &&
                    progress.label === null ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      <T>No activity matches these filters.</T>
                    </Text>
                  ) : (
                    <>
                      {sourceMessages.map((message) => (
                        <Text key={message} className="text-sm text-foreground-muted">
                          {message}
                        </Text>
                      ))}
                      <UsageUpdating dimmed={progress.dimmed} label={progress.label}>
                        {wide ? (
                          <View className="flex-row gap-6">
                            <View className="w-72 gap-4 rounded-[24px] border-continuous bg-grouped-card p-4">
                              <UsageSummary merged={merged} metric={metric} />
                              <UsageRows
                                entries={merged.providers}
                                metric={metric}
                                chartHiddenProviders={chartHiddenProviders}
                                onToggleChartProvider={toggleChartProvider}
                              />
                            </View>
                            <View className="min-w-0 flex-1">
                              <ChartCard
                                {...chart}
                                height={WIDE_CHART_HEIGHT}
                                fill
                                title={m(CHART_TITLES[grouping][metric])}
                              />
                            </View>
                          </View>
                        ) : (
                          <ChartCard {...chart} height={CHART_HEIGHT} />
                        )}
                        <TotalsSection
                          merged={merged}
                          isPast24Hours={isPast24Hours}
                          columns={width >= 900 ? 6 : wide ? 3 : 2}
                        />
                        <BreakdownSection merged={merged} metric={metric} wide={wide} />
                        <UsageBreakdownSection
                          entries={merged.entries}
                          view={usageTableView(usageView.view, metric)}
                          chartSeries={chartSeries}
                          context={labelContext}
                          metric={metric}
                          wide={wide}
                          onViewChange={usageView.update}
                        />
                      </UsageUpdating>
                    </>
                  )}
                </>
              )}
            </Animated.View>
          </View>
        </ScrollView>
      )}
    </SettingsScreen>
  );
}

function UsageUpdating({
  dimmed,
  label,
  children,
}: {
  readonly dimmed: boolean;
  readonly label: string | null;
  readonly children: ReactNode;
}) {
  const reduceMotion = useReduceMotionEnabled();
  // The delay keeps a quick refresh from flashing the content.
  const dimStyle = {
    opacity: dimmed ? 0.5 : 1,
    transitionProperty: "opacity",
    transitionDuration: reduceMotion ? 0 : 150,
    transitionDelay: dimmed ? 150 : 0,
  } as const;

  return (
    <View>
      <Animated.View style={dimStyle} className="gap-6" accessibilityState={{ busy: dimmed }}>
        {children}
      </Animated.View>
      {label !== null ? (
        <Animated.View
          entering={FadeIn.delay(150).duration(150).reduceMotion(ReduceMotion.System)}
          accessibilityLiveRegion="polite"
          pointerEvents="none"
          className="absolute right-4 top-4 h-5 max-w-[55%] flex-row items-center gap-1.5"
        >
          <AppActivityIndicator size="small" colorClassName="accent-adaptive-sky-600-400" />
          <Text className="shrink text-sm text-adaptive-sky-600-400" numberOfLines={1}>
            {label}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

function ChartCard(props: {
  readonly merged: MergedUsage;
  readonly metric: UsagePivotMetric;
  /** What the chart plots: the full chart less any providers hidden from it. */
  readonly series: UsageChartSeries;
  /** Whether the window has anything to plot before providers are hidden. */
  readonly hasActivity: boolean;
  readonly labelContext: UsageLabelContext;
  readonly onChartDimensionsChange: (dimensions: readonly UsageChartDimension[]) => void;
  readonly onGroupingChange: (grouping: (typeof USAGE_DAY_GROUPINGS)[number]) => void;
  readonly chartHiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly onToggleChartProvider: (provider: UsageProviderKind) => void;
  readonly height: number;
  /** Replaces the summary when it sits beside the chart. */
  readonly title?: string;
  /** Grows the chart past `height` to match a taller neighbouring column. */
  readonly fill?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { merged, metric, series, labelContext } = props;
  const { grouping, timeZone, hour12 } = labelContext;
  const locale = useLocale();
  const { stack, dimensions } = series;
  const [fillHeight, setFillHeight] = useState(0);
  const { fontScale } = useWindowDimensions();
  const { appearance } = useAppearancePreferences();
  // Labels grow with both text-size settings; a fixed width wraps "Month".
  const groupingControlWidth =
    GROUPING_CONTROL_WIDTH *
    Math.max(1, (appearance.baseFontSize / DEFAULT_BASE_FONT_SIZE) * fontScale);
  const height = props.fill ? Math.max(fillHeight, props.height) : props.height;
  const labels = usageSeriesLabels(stack.series, dimensions, labelContext);
  const periods = stack.columns.map((column) => column.period);
  const firstPeriod = periods[0];
  const lastPeriod = periods[periods.length - 1];
  const chart =
    stack.series.length > 0 ? (
      <UsageDailyChart series={series} height={height} />
    ) : (
      <View style={{ height }} className="items-center justify-center">
        <Text className="text-base text-foreground-muted">
          {props.hasActivity ? (
            <T>Every provider is hidden from the chart.</T>
          ) : (
            <T>No activity in this window.</T>
          )}
        </Text>
      </View>
    );

  return (
    <View
      className={`gap-4 rounded-[24px] border-continuous bg-grouped-card p-4${props.fill ? " flex-1" : ""}`}
    >
      {props.title ? (
        <Text className="text-sm font-t3-medium text-foreground">{props.title}</Text>
      ) : (
        <UsageSummary merged={merged} metric={metric} />
      )}

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <ListFilterMenu
          label={
            dimensions.length === 0
              ? gt`Total`
              : dimensions.map((dimension) => m(USAGE_DIMENSION_NAMES[dimension])).join(" · ")
          }
          accessibilityLabel={gt`Chart by`}
          actions={USAGE_CHART_DIMENSIONS.map((dimension) => ({
            id: dimension,
            title: m(USAGE_DIMENSION_NAMES[dimension]),
            state: dimensions.includes(dimension) ? ("on" as const) : ("off" as const),
          }))}
          onSelect={(id) =>
            props.onChartDimensionsChange(
              USAGE_CHART_DIMENSIONS.filter((dimension) =>
                dimension === id ? !dimensions.includes(dimension) : dimensions.includes(dimension),
              ),
            )
          }
        />
        {grouping === "hour" ? null : (
          <View style={{ width: groupingControlWidth }}>
            <SegmentedControl
              options={USAGE_DAY_GROUPINGS.map((option) => ({
                value: option,
                label: m(USAGE_GROUPING_NAMES[option]),
              }))}
              selected={grouping}
              onSelect={props.onGroupingChange}
              size="compact"
              variant="card"
            />
          </View>
        )}
      </View>

      {props.fill ? (
        // Absolute so the measured slot can shrink again when the neighbour gets shorter.
        <View
          className="flex-1"
          style={{ minHeight: props.height }}
          onLayout={(event) => setFillHeight(event.nativeEvent.layout.height)}
        >
          <View className="absolute inset-0">{chart}</View>
        </View>
      ) : (
        chart
      )}

      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-tertiary">
            {firstPeriod === undefined
              ? ""
              : formatUsagePeriodShort(firstPeriod, grouping, timeZone, hour12, locale)}
          </Text>
          <Text className="text-xs text-foreground-tertiary">
            {lastPeriod === undefined
              ? ""
              : formatUsagePeriodShort(lastPeriod, grouping, timeZone, hour12, locale)}
          </Text>
        </View>
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          {stack.series.map((entry, index) => (
            <View key={entry.key} className="max-w-full flex-row items-center gap-1.5">
              <View
                className="size-2 rounded-full"
                style={{ backgroundColor: series.colors.get(entry.key) }}
              />
              <Text className="shrink text-xs text-foreground-muted" numberOfLines={1}>
                {labels[index]}
              </Text>
            </View>
          ))}
        </View>
      </View>
      {props.title ? null : (
        <UsageRows
          entries={merged.providers}
          metric={metric}
          chartHiddenProviders={props.chartHiddenProviders}
          onToggleChartProvider={props.onToggleChartProvider}
        />
      )}
    </View>
  );
}

function sessionLabel(count: number, locale: string, resolve: MessageResolver) {
  const formatted = formatCount(count, locale);
  return resolve(
    msg`${plural({ count }, { one: part`${{ formatted }} session`, other: part`${{ formatted }} sessions` })}`,
  );
}

function tokenLabel(count: number, tokens: string, resolve: MessageResolver) {
  return resolve(
    msg`${plural({ count }, { one: part`${{ tokens }} token`, other: part`${{ tokens }} tokens` })}`,
  );
}

function UsageSummary({
  merged,
  metric,
}: {
  readonly merged: MergedUsage;
  readonly metric: UsagePivotMetric;
}) {
  const m = useMessages();
  const gt = useGT();
  const locale = useFormattingLocale();
  const sessions = sessionLabel(merged.sessions, locale, m);
  return (
    <View
      accessible
      accessibilityLabel={
        metric === "tokens"
          ? `${tokenLabel(merged.totalTokens, formatCount(merged.totalTokens, locale), m)}, ${sessions}`
          : undefined
      }
      className="gap-0.5"
    >
      <Text
        className="text-4xl font-t3-bold tabular-nums text-foreground"
        adjustsFontSizeToFit
        numberOfLines={1}
      >
        {metric === "cost"
          ? formatUsd(merged.costUsd, locale)
          : formatTokens(merged.totalTokens, locale)}
      </Text>
      <Text className="text-sm text-foreground-muted">
        {sessions}
        {metric === "cost" ? ` · ${gt`API estimate`}` : null}
      </Text>
    </View>
  );
}

function UsageRows({
  entries,
  metric,
  columns = 1,
  chartHiddenProviders,
  onToggleChartProvider,
}: {
  readonly entries: MergedUsage["providers"] | MergedUsage["models"];
  readonly metric: UsagePivotMetric;
  readonly columns?: 1 | 2;
  /** Provider rows become toggles that hide the provider from the chart. */
  readonly chartHiddenProviders?: ReadonlySet<UsageProviderKind>;
  readonly onToggleChartProvider?: (provider: UsageProviderKind) => void;
}) {
  const colors = useProviderColors();
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  if (entries.length === 0) return null;
  const cost = metric === "cost";
  // Hermes lacks toSorted.
  const ordered = [...entries].sort((a, b) =>
    cost
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  return (
    <View className="flex-row flex-wrap gap-y-4">
      {ordered.map((entry, index) => {
        const { provider } = entry;
        const model = "model" in entry;
        const unpriced = model && isModelCostUnknown(entry);
        const amount = unpriced
          ? gt({ context: "model with no known price" })`Unpriced`
          : formatUsd(entry.costUsd, locale);
        const tokens = formatTokens(entry.totalTokens, locale);
        const share =
          cost && unpriced
            ? null
            : formatPercent(cost ? entry.costShare : entry.tokenShare, undefined, locale);
        const name = model ? entry.model : PROVIDER_LABEL[provider];
        const detail = model ? PROVIDER_LABEL[provider] : sessionLabel(entry.sessions, locale, m);
        const spokenTokens = tokenLabel(
          entry.totalTokens,
          formatCount(entry.totalTokens, locale),
          m,
        );
        const toggles = !model && onToggleChartProvider !== undefined;
        const plotted = !chartHiddenProviders?.has(provider);
        return (
          <Pressable
            key={model ? `${provider}:${entry.model}` : provider}
            accessible
            accessibilityLabel={[
              name,
              detail,
              cost ? amount : spokenTokens,
              share && (cost ? gt`${{ share }} of cost` : gt`${{ share }} of tokens`),
              cost ? spokenTokens : amount,
            ]
              .filter(Boolean)
              .join(", ")}
            {...(toggles
              ? {
                  accessibilityRole: "togglebutton" as const,
                  accessibilityState: { checked: plotted },
                  accessibilityHint: plotted
                    ? gt`Hides it from the chart`
                    : gt`Shows it in the chart`,
                  onPress: () => onToggleChartProvider(provider),
                }
              : {})}
            style={{ opacity: toggles && !plotted ? 0.4 : 1 }}
            className={cn(
              "flex-row items-center gap-3",
              columns === 1 ? "w-full" : index % 2 === 0 ? "w-1/2 pr-4" : "w-1/2 pl-4",
            )}
          >
            <ProviderIcon provider={provider === "claude" ? "claudeAgent" : provider} size={20} />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-base font-t3-medium text-foreground" numberOfLines={2}>
                {name}
              </Text>
              <View className="flex-row items-center gap-1.5">
                {model ? null : (
                  <View
                    className="size-2 rounded-full"
                    style={{ backgroundColor: colors[provider] }}
                  />
                )}
                <Text className="shrink text-sm tabular-nums text-foreground-muted">
                  {[share, detail].filter(Boolean).join(" · ")}
                </Text>
              </View>
            </View>
            <View className="max-w-[46%] items-end gap-0.5">
              <Text className="text-base font-t3-medium tabular-nums text-foreground">
                {cost ? amount : tokens}
              </Text>
              <Text className="text-sm tabular-nums text-foreground-muted">
                {cost ? tokenLabel(entry.totalTokens, tokens, m) : amount}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function TotalsSection(props: {
  readonly merged: MergedUsage;
  readonly isPast24Hours: boolean;
  readonly columns: number;
}) {
  const { merged } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const activePeriods = (props.isPast24Hours ? merged.hourly : merged.daily).filter(
    (period) => period.totalTokens > 0,
  ).length;
  const periodAverage = activePeriods === 0 ? 0 : merged.totalTokens / activePeriods;
  const observedInput = merged.uncachedInputTokens + merged.cachedInputTokens;
  const cachedShare = observedInput === 0 ? 0 : merged.cachedInputTokens / observedInput;
  const { thinking } = splitOutputTokens(merged);

  return (
    <SettingsSection title={gt`Totals`}>
      <View className="flex-row flex-wrap gap-y-5 px-2 py-4">
        <MetricCell
          columns={props.columns}
          label={gt`Processed tokens`}
          value={formatTokens(merged.totalTokens, locale)}
          detail={
            props.isPast24Hours
              ? gt`${{ tokens: formatTokens(periodAverage, locale) }} per active hour`
              : gt`${{ tokens: formatTokens(periodAverage, locale) }} per active day`
          }
        />
        <MetricCell
          columns={props.columns}
          label={gt`Cache savings`}
          value={formatCacheSavings(merged.costQuality, m, locale)}
          detail={
            merged.costQuality.cacheSavingsStatus === "complete" && merged.costUsd > 0
              ? gt`${{
                  ratio: new Intl.NumberFormat(locale, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }).format(merged.costQuality.cacheSavingsUsd / merged.costUsd),
                }}x the raw cost`
              : gt({
                  context: "detail under the cache savings amount, compared with full input prices",
                })`vs full input rates`
          }
        />
        <MetricCell
          columns={props.columns}
          label={gt`Cached input`}
          value={formatTokens(merged.cachedInputTokens, locale)}
          detail={gt`${{ share: formatPercent(cachedShare, undefined, locale) }} of observed input`}
        />
        <MetricCell
          columns={props.columns}
          label={gt`Uncached input`}
          value={formatTokens(merged.uncachedInputTokens, locale)}
          detail={gt`${plural(
            { n: merged.cacheCreationTokens },
            {
              one: part`${{ tokens: formatTokens(merged.cacheCreationTokens, locale) }} token written to cache`,
              other: part`${{ tokens: formatTokens(merged.cacheCreationTokens, locale) }} tokens written to cache`,
            },
          )}`}
        />
        <MetricCell
          columns={props.columns}
          label={gt({ context: "output tokens" })`Output`}
          value={formatTokens(merged.outputTokens, locale)}
          detail={
            thinking > 0 ? gt`incl. ${{ tokens: formatTokens(thinking, locale) }} reasoning` : null
          }
        />
        <MetricCell
          columns={props.columns}
          label={gt({ context: "share of usage records with no known price" })`Unpriced`}
          value={formatPercent(merged.costQuality.unpricedShare, undefined, locale)}
          detail={gt({
            context: "detail under a percentage of usage records that have no known price",
          })`of records, excluded from cost`}
        />
      </View>
    </SettingsSection>
  );
}

function BreakdownSection(props: {
  readonly merged: MergedUsage;
  readonly metric: UsagePivotMetric;
  readonly wide: boolean;
}) {
  const tokens = props.metric === "tokens";
  const { categoryCost, speedCost } = props.merged;
  const { thinking, otherOutput } = splitOutputTokens(props.merged);
  const colors = useUsageMixColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  const byType = [
    {
      label: gt({ context: "input tokens" })`Input`,
      value: tokens ? props.merged.uncachedInputTokens : categoryCost.input,
      color: colors.input,
    },
    {
      label: gt`Cache read`,
      value: tokens ? props.merged.cachedInputTokens : categoryCost.cacheRead,
      color: colors.cacheRead,
    },
    {
      label: gt`Cache write`,
      value: tokens ? props.merged.cacheCreationTokens : categoryCost.cacheWrite,
      color: colors.cacheWrite,
    },
    {
      label: gt`Thinking`,
      value: tokens ? thinking : 0,
      color: colors.other,
    },
    {
      label: tokens && thinking > 0 ? gt`Other output` : gt({ context: "output tokens" })`Output`,
      value: tokens ? otherOutput : categoryCost.output,
      color: colors.output,
    },
    // Reported cost with no rates to split it, or from older servers. Below a
    // cent it is rounding, not usage.
    {
      label: gt({ context: "cost category" })`Other`,
      value: !tokens && categoryCost.unsplit >= 0.005 ? categoryCost.unsplit : 0,
      color: colors.other,
    },
  ];
  const bySpeed = [
    {
      label: gt({ context: "model speed tier" })`Standard`,
      value: speedCost.standard,
      color: colors.standard,
    },
    {
      label: gt({ context: "model speed tier" })`Fast`,
      value: speedCost.fast,
      color: colors.fast,
    },
    {
      label: gt({ context: "model speed tier" })`Ultrafast`,
      value: speedCost.ultrafast,
      color: colors.ultrafast,
    },
  ];
  if (tokens ? props.merged.totalTokens <= 0 : props.merged.costUsd <= 0) return null;

  return (
    <SettingsSection
      title={
        tokens
          ? gt({ context: "usage view tab" })`Tokens`
          : gt({ context: "section heading" })`Cost`
      }
    >
      <View className={props.wide ? "flex-row" : undefined}>
        <View className={props.wide ? "min-w-0 flex-1" : undefined}>
          <ShareBar label={gt`By type`} segments={byType} metric={props.metric} />
        </View>
        {!tokens && speedCost.fast + speedCost.ultrafast > 0 ? (
          <View
            className={
              props.wide
                ? "min-w-0 flex-1 border-l border-border-subtle"
                : "border-t border-border-subtle"
            }
          >
            <ShareBar
              label={gt`By speed`}
              segments={bySpeed}
              metric="cost"
              aside={gt`${{ cost: formatUsd(speedCost.premium, locale) }} premium`}
            />
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

function ShareBar(props: {
  readonly metric: UsagePivotMetric;
  readonly label: string;
  readonly segments: readonly { label: string; value: number; color: string }[];
  readonly aside?: string;
}) {
  const locale = useFormattingLocale();
  const visible = props.segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;

  return (
    <View className="gap-3 p-4">
      <View className="flex-row items-baseline justify-between gap-3">
        <Text className="text-sm text-foreground-muted">{props.label}</Text>
        {props.aside ? (
          <Text className="text-sm tabular-nums text-foreground-muted">{props.aside}</Text>
        ) : null}
      </View>
      <View className="h-2 flex-row gap-0.5">
        {visible.map((segment) => (
          <View
            key={segment.label}
            className="h-full rounded-sm"
            // Grow by percent share: flex-grow values summing under 1 leave part of the track empty.
            style={{ flex: (segment.value / total) * 100, backgroundColor: segment.color }}
          />
        ))}
      </View>
      <View className="flex-row flex-wrap gap-x-4 gap-y-1.5">
        {visible.map((segment) => (
          <View key={segment.label} className="flex-row items-center gap-1.5">
            <View className="size-2 rounded-sm" style={{ backgroundColor: segment.color }} />
            <Text className="text-sm text-foreground-muted">{segment.label}</Text>
            <Text className="text-sm tabular-nums text-foreground">
              {props.metric === "tokens"
                ? formatTokens(segment.value, locale)
                : formatUsd(segment.value, locale)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function MetricCell(props: {
  readonly label: string;
  readonly value: string;
  readonly detail: string | null;
  readonly columns: number;
}) {
  return (
    <View accessible className="gap-0.5 px-2" style={{ width: `${100 / props.columns}%` }}>
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <Text className="text-xl font-t3-medium tabular-nums text-foreground">{props.value}</Text>
      {props.detail ? (
        <Text className="text-xs text-foreground-tertiary">{props.detail}</Text>
      ) : null}
    </View>
  );
}

function usageEnvironmentStatus(
  environment: EnvironmentUsageStatus,
  refreshing: boolean,
  resolve: MessageResolver,
): string {
  if (
    environment.summary &&
    !isCompatibleUsageContractVersion(environment.summary.contractVersion, USAGE_CONTRACT_VERSION)
  ) {
    return formatUsageContractMismatch(
      environment.label,
      {
        direction:
          environment.summary.contractVersion < USAGE_CONTRACT_VERSION
            ? "serverBehind"
            : "clientBehind",
      },
      resolve,
    );
  }
  if (environment.error)
    return environment.summary
      ? resolve(msg`${{ error: environment.error }} Showing last reported usage.`)
      : environment.error;
  if (!environment.isConnected)
    return environment.summary
      ? environment.isConnecting
        ? resolve(msg("Connecting · showing last reported usage"))
        : resolve(msg("Reconnecting · showing last reported usage"))
      : resolve(msg("Waiting for connection…"));
  const progress = usageEnvironmentProgress(environment, refreshing);
  if (progress.phase === "loading") return resolve(msg("Loading usage…"));
  if (progress.phase === "stale") return resolve(msg("Updating usage…"));
  if (progress.phase === "partway")
    return updatingProvidersLabel(progress.providers, providerLabel, resolve);
  return resolve(msg("Usage up to date"));
}
