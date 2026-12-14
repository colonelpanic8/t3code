import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeSettingsFeed,
  nextSettingsFeedState,
  parseSettingsFeedUrl,
  type SanitizeManagedPreferences,
} from "./settingsFeed";

const keepThemeMode: SanitizeManagedPreferences = (preferences) =>
  preferences.themeMode === undefined ? {} : { themeMode: preferences.themeMode };

describe("settings feed", () => {
  it("returns the sanitized preferences of a version 1 feed", () => {
    const decoded = decodeSettingsFeed(
      JSON.stringify({ version: 1, preferences: { themeMode: "dark", followUpBehavior: "steer" } }),
      keepThemeMode,
    );
    expect(decoded).toEqual(Result.succeed({ themeMode: "dark" }));
  });

  it("rejects files that are not a version 1 feed", () => {
    const decode = (text: string) => decodeSettingsFeed(text, keepThemeMode);
    expect(Result.isFailure(decode("not json"))).toBe(true);
    expect(Result.isFailure(decode(JSON.stringify({ version: 2, preferences: {} })))).toBe(true);
    expect(Result.isFailure(decode(JSON.stringify({ version: 1 })))).toBe(true);
    expect(Result.isFailure(decode(JSON.stringify({ version: 1, preferences: [] })))).toBe(true);
  });

  it("keeps the last good values when a refresh fails", () => {
    const previous = {
      url: "https://example.com/settings.age",
      managed: { followUpBehavior: "steer" as const },
      fetchedAt: 1,
    };
    expect(nextSettingsFeedState(previous, Result.fail("offline"), 2)).toEqual({
      ...previous,
      error: "offline",
    });
    expect(nextSettingsFeedState(previous, Result.succeed({ themeMode: "dark" }), 3)).toEqual({
      url: previous.url,
      managed: { themeMode: "dark" },
      fetchedAt: 3,
    });
  });

  it("accepts only plain https addresses", () => {
    expect(Result.isSuccess(parseSettingsFeedUrl(" https://example.com/s.age "))).toBe(true);
    expect(Result.isFailure(parseSettingsFeedUrl("http://example.com/s.age"))).toBe(true);
    expect(Result.isFailure(parseSettingsFeedUrl("https://user:pw@example.com/s.age"))).toBe(true);
  });
});
