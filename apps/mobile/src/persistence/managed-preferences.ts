import { PullRequestMergeMethod, type SidebarProjectGroupingMode } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ComposerEnterBehavior } from "../lib/composerEnterBehavior";
import type { FollowUpBehavior } from "../lib/followUpBehavior";
import { MOBILE_THEME_IDS, type MobileThemeMode } from "../lib/mobileTheme";
import type { Preferences } from "./mobile-preferences";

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
] as const satisfies ReadonlyArray<keyof Preferences>;
export type ManageablePreferenceKey = (typeof MANAGEABLE_PREFERENCE_KEYS)[number];
export type ManagedPreferences = Partial<Pick<Preferences, ManageablePreferenceKey>>;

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

type ModelFavorite = NonNullable<Preferences["modelFavorites"]>[number];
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
  readonly [K in ManageablePreferenceKey]: (value: unknown) => Preferences[K] | undefined;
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
export function sanitizeManagedPreferences(parsed: Preferences): ManagedPreferences {
  const managed: Record<string, unknown> = {};
  for (const key of MANAGEABLE_PREFERENCE_KEYS) {
    const value = SANITIZERS[key](parsed[key]);
    if (value !== undefined) managed[key] = value;
  }
  return managed as ManagedPreferences;
}
