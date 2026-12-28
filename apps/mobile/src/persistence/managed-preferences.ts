import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { PullRequestMergeMethod } from "@t3tools/contracts/pullRequest";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import type { ComposerEnterBehavior } from "../lib/composerEnterBehavior";
import type { FollowUpBehavior } from "../lib/followUpBehavior";
import { MOBILE_THEME_IDS, type MobileThemeId, type MobileThemeMode } from "../lib/mobileTheme";

// The feed-managed subset of mobile-preferences' Preferences, declared here so this
// module stays free of that one's native imports (and of an import cycle with it).
export interface ManagedPreferences {
  readonly pullRequestHideTestFiles?: boolean;
  readonly pullRequestMergeMethod?: PullRequestMergeMethod;
  readonly liveActivitiesEnabled?: boolean;
  readonly themeId?: MobileThemeId;
  readonly lightThemeId?: MobileThemeId;
  readonly darkThemeId?: MobileThemeId;
  readonly themeMode?: MobileThemeMode;
  readonly baseFontSize?: number;
  readonly terminalFontSize?: number | null;
  readonly markdownFontSize?: number;
  readonly codeFontSize?: number | null;
  readonly codeWordBreak?: boolean;
  readonly composerEnterBehavior?: ComposerEnterBehavior;
  readonly followUpBehavior?: FollowUpBehavior;
  readonly projectGroupingEnabled?: boolean;
  readonly projectGroupingMode?: SidebarProjectGroupingMode;
  readonly workingShelfEnabled?: boolean;
  readonly modelFavorites?: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
  }>;
}

/** Preferences a settings feed may set. Device-local state never comes from a feed. */
export const MANAGEABLE_PREFERENCE_KEYS = [
  "pullRequestHideTestFiles",
  "pullRequestMergeMethod",
  "liveActivitiesEnabled",
  "themeId",
  "lightThemeId",
  "darkThemeId",
  "themeMode",
  "baseFontSize",
  "terminalFontSize",
  "markdownFontSize",
  "codeFontSize",
  "codeWordBreak",
  "composerEnterBehavior",
  "followUpBehavior",
  "projectGroupingEnabled",
  "projectGroupingMode",
  "workingShelfEnabled",
  "modelFavorites",
] as const satisfies ReadonlyArray<keyof ManagedPreferences>;
export type ManageablePreferenceKey = (typeof MANAGEABLE_PREFERENCE_KEYS)[number];

const keep =
  <T>(is: (value: unknown) => value is T) =>
  (value: unknown): T | undefined =>
    is(value) ? value : undefined;
const oneOf =
  <const T extends string>(values: ReadonlyArray<T>) =>
  (value: unknown): value is T =>
    typeof value === "string" && (values as ReadonlyArray<string>).includes(value);
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isNumber = (value: unknown): value is number => typeof value === "number";
const isNumberOrNull = (value: unknown): value is number | null =>
  typeof value === "number" || value === null;
const isThemeId = oneOf(MOBILE_THEME_IDS);

type ModelFavorite = NonNullable<ManagedPreferences["modelFavorites"]>[number];
const isModelFavorite = (favorite: unknown): favorite is ModelFavorite =>
  typeof favorite === "object" &&
  favorite !== null &&
  "provider" in favorite &&
  typeof favorite.provider === "string" &&
  favorite.provider.length > 0 &&
  "model" in favorite &&
  typeof favorite.model === "string" &&
  favorite.model.trim().length > 0;

// Mirrors the checks `sanitizePreferences` applies to the same keys.
const SANITIZERS: {
  readonly [K in ManageablePreferenceKey]: (value: unknown) => ManagedPreferences[K] | undefined;
} = {
  pullRequestHideTestFiles: keep(isBoolean),
  pullRequestMergeMethod: keep(Schema.is(PullRequestMergeMethod)),
  liveActivitiesEnabled: keep(isBoolean),
  themeId: keep(isThemeId),
  lightThemeId: keep(isThemeId),
  darkThemeId: keep(isThemeId),
  themeMode: keep(oneOf<MobileThemeMode>(["system", "light", "dark"])),
  baseFontSize: keep(isNumber),
  terminalFontSize: keep(isNumberOrNull),
  markdownFontSize: keep(isNumber),
  codeFontSize: keep(isNumberOrNull),
  codeWordBreak: keep(isBoolean),
  composerEnterBehavior: keep(oneOf<ComposerEnterBehavior>(["send", "newline"])),
  followUpBehavior: keep(oneOf<FollowUpBehavior>(["queue", "steer"])),
  projectGroupingEnabled: keep(isBoolean),
  projectGroupingMode: keep(
    oneOf<SidebarProjectGroupingMode>(["repository", "repository_path", "separate"]),
  ),
  workingShelfEnabled: keep(isBoolean),
  modelFavorites: (value) => (Array.isArray(value) ? value.filter(isModelFavorite) : undefined),
};

/** Keeps the manageable keys whose values are valid; everything else in `parsed` is dropped. */
export function sanitizeManagedPreferences(
  parsed: Partial<Record<ManageablePreferenceKey, unknown>>,
): ManagedPreferences {
  const managed: Record<string, unknown> = {};
  for (const key of MANAGEABLE_PREFERENCE_KEYS) {
    const value = SANITIZERS[key](parsed[key]);
    if (value !== undefined) managed[key] = value;
  }
  return managed as ManagedPreferences;
}
