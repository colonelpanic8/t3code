import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  formatDayShort,
  formatHourShort,
  formatMonthShort,
  formatRelativeHourShort,
} from "@t3tools/shared/usageFormat";
import type { UsageEntry } from "@t3tools/shared/usageMerge";
import {
  USAGE_DIMENSIONS,
  buildStackedColumns,
  usageRowKey,
  type UsageDimension,
  type UsagePivotMetric,
  type UsagePivotRow,
  type UsageStack,
  type UsageTimeGrouping,
} from "@t3tools/shared/usagePivot";
import { msg, mSource } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import type { UsageChartDimension } from "./usagePagePreferences";
import { breakdownHourLabel } from "./usageBreakdown";
import { PROVIDER_PRESENTATION } from "./usageProviders";

export interface UsageLabelContext {
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  readonly grouping: UsageTimeGrouping;
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly hours?: readonly string[];
  readonly resolve?: MessageResolver;
}

export const DIMENSION_NAMES: { readonly [Dimension in UsageDimension]: string } = {
  host: msg("Host"),
  account: msg("Account"),
  environment: msg("Environment"),
  provider: msg("Provider"),
  model: msg("Model"),
  period: msg("Period"),
};

export const GROUPING_NAMES: { readonly [Grouping in UsageTimeGrouping]: string } = {
  hour: msg("Hour"),
  day: msg("Day"),
  week: msg("Week"),
  month: msg("Month"),
};

export const CHART_TITLES: {
  readonly [Grouping in UsageTimeGrouping]: { readonly [Metric in UsagePivotMetric]: string };
} = {
  hour: { tokens: msg("Hourly processed tokens"), cost: msg("Hourly cost") },
  day: { tokens: msg("Daily processed tokens"), cost: msg("Daily cost") },
  week: { tokens: msg("Weekly processed tokens"), cost: msg("Weekly cost") },
  month: { tokens: msg("Monthly processed tokens"), cost: msg("Monthly cost") },
};

/** A compact period name for axis ticks. */
export function formatPeriodShort(
  period: string,
  grouping: UsageTimeGrouping,
  timeZone: string,
  hour12 = true,
): string {
  if (grouping === "hour") return formatHourShort(period, timeZone, hour12);
  return grouping === "month" ? formatMonthShort(period) : formatDayShort(period);
}

/** A period name that stands on its own, as in a table row or hover readout. */
export function formatPeriod(
  period: string,
  grouping: UsageTimeGrouping,
  timeZone: string,
  referenceTime?: string,
  hour12 = true,
  resolve: MessageResolver = mSource,
): string {
  if (grouping === "hour" && referenceTime !== undefined) {
    return formatRelativeHourShort(period, referenceTime, timeZone, hour12);
  }
  return grouping === "week"
    ? resolve(msg`Week of ${{ day: formatDayShort(period) }}`)
    : formatPeriodShort(period, grouping, timeZone, hour12);
}

const DIMENSION_LABEL: {
  readonly [Dimension in UsageDimension]: (
    row: UsagePivotRow,
    context: UsageLabelContext,
  ) => string | undefined;
} = {
  host: (row) => row.host,
  account: (row) => row.accountLabel,
  environment: (row, context) =>
    row.environmentId === undefined
      ? undefined
      : (context.environmentLabels.get(row.environmentId) ?? row.environmentId),
  provider: (row) =>
    row.provider === undefined ? undefined : PROVIDER_PRESENTATION[row.provider].label,
  model: (row) => row.model,
  period: (row, context) =>
    row.period === undefined
      ? undefined
      : context.grouping === "hour" && context.hours !== undefined
        ? breakdownHourLabel(row.period, context.hours, context.timeZone, context.hour12)
        : formatPeriod(
            row.period,
            context.grouping,
            context.timeZone,
            undefined,
            context.hour12,
            context.resolve,
          ),
};

/** The row's values for the given dimensions, joined in the fixed dimension order. */
export function usageRowLabel(
  row: UsagePivotRow,
  dimensions: readonly UsageDimension[],
  context: UsageLabelContext,
): string {
  return USAGE_DIMENSIONS.filter((dimension) => dimensions.includes(dimension))
    .flatMap((dimension) => DIMENSION_LABEL[dimension](row, context) ?? [])
    .join(" · ");
}

/**
 * Chart series names. With models split but providers not, a model name that
 * several providers serve is named with its provider so the two read apart.
 */
export function usageSeriesLabels(
  series: readonly { readonly row: UsagePivotRow | null }[],
  dimensions: readonly UsageDimension[],
  context: UsageLabelContext,
): readonly string[] {
  const resolve = context.resolve ?? mSource;
  const labels = series.map(({ row }) =>
    row === null
      ? resolve(msg("Other"))
      : dimensions.length === 0
        ? resolve(msg("Total"))
        : usageRowLabel(row, dimensions, context),
  );
  if (
    (!dimensions.includes("model") && !dimensions.includes("account")) ||
    dimensions.includes("provider")
  )
    return labels;
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return series.map(({ row }, index) => {
    const label = labels[index] ?? "";
    return row !== null && (counts.get(label) ?? 0) > 1
      ? usageRowLabel(row, [...dimensions, "provider"], context)
      : label;
  });
}

/** Hues spaced for separation, at a lightness that reads on both themes. */
const SERIES_PALETTE = [255, 40, 150, 310, 85, 200, 0, 120, 280, 60].map(
  (hue) => `oklch(0.68 0.13 ${hue})`,
);
const OTHER_SERIES_COLOR = "color-mix(in oklab, var(--foreground) 40%, var(--background))";
const TOTAL_SERIES_COLOR = "var(--contrast-foreground)";

export interface UsageChartSeries {
  readonly dimensions: readonly UsageChartDimension[];
  readonly stack: UsageStack;
  /** Every kept series, "Other", and each series folded into it. */
  readonly colors: ReadonlyMap<string, string>;
}

/**
 * Provider series keep their provider colors. Other series take palette slots
 * in key order, so a series keeps its color while the ranking moves.
 */
function keptSeriesColors(
  rows: readonly UsagePivotRow[],
  dimensions: readonly UsageChartDimension[],
): readonly (readonly [string, string])[] {
  if (dimensions.length === 1 && dimensions[0] === "provider") {
    return rows.flatMap((row) =>
      row.provider === undefined ? [] : [[row.key, PROVIDER_PRESENTATION[row.provider].color]],
    );
  }
  if (dimensions.length === 0) return rows.map((row) => [row.key, TOTAL_SERIES_COLOR]);
  return rows
    .map((row) => row.key)
    .toSorted()
    .map((key, index) => [key, SERIES_PALETTE[index % SERIES_PALETTE.length] ?? ""]);
}

export function buildUsageChartSeries(
  entries: readonly UsageEntry[],
  dimensions: readonly UsageChartDimension[],
  grouping: UsageTimeGrouping,
  periods: readonly string[],
  metric: UsagePivotMetric,
): UsageChartSeries {
  const stack = buildStackedColumns(entries, dimensions, grouping, periods, metric);
  const kept = stack.series.flatMap((series) => (series.row === null ? [] : [series.row]));
  const other = stack.series.filter((series) => series.row === null).map((series) => series.key);
  const colors = new Map([
    ...keptSeriesColors(kept, dimensions),
    ...[...other, ...stack.folded].map((key) => [key, OTHER_SERIES_COLOR] as const),
  ]);
  return { dimensions, stack, colors };
}

/** The chart without some providers' usage. Series keep their colors from the full chart. */
export function withoutChartProviders(
  full: UsageChartSeries,
  entries: readonly UsageEntry[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
  grouping: UsageTimeGrouping,
  periods: readonly string[],
  metric: UsagePivotMetric,
): UsageChartSeries {
  if (hiddenProviders.size === 0) return full;
  const shown = buildUsageChartSeries(
    entries.filter((entry) => !hiddenProviders.has(entry.bucket.provider)),
    full.dimensions,
    grouping,
    periods,
    metric,
  );
  const folded = new Set([...shown.stack.folded, ...full.stack.folded]);
  const colors = new Map(
    [...shown.colors].map(([key, color]) => [
      key,
      folded.has(key) ? color : (full.colors.get(key) ?? color),
    ]),
  );
  return { ...shown, colors };
}

const ROW_VALUE: {
  readonly [Dimension in UsageChartDimension]: (row: UsagePivotRow) => string | undefined;
} = {
  host: (row) => row.host,
  account: (row) => row.accountId,
  environment: (row) => row.environmentId,
  provider: (row) => row.provider,
  model: (row) => row.model,
};

/**
 * The color of the chart band a row falls in, if the row carries every value
 * the chart splits by. A single total band marks nothing.
 */
export function usageRowSeriesColor(
  series: UsageChartSeries,
  row: UsagePivotRow,
): string | undefined {
  const { dimensions } = series;
  if (dimensions.length === 0) return undefined;
  if (!dimensions.every((dimension) => ROW_VALUE[dimension](row) !== undefined)) return undefined;
  return series.colors.get(usageRowKey(row, dimensions));
}
