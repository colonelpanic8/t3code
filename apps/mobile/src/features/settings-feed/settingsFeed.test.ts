import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { decodeSettingsFeed, nextSettingsFeedState, parseSettingsFeedUrl } from "./settingsFeed";

const decodePreferences = (preferences: unknown) =>
  decodeSettingsFeed(JSON.stringify({ version: 1, preferences }));

describe("settings feed", () => {
  it("keeps only the preferences a feed may manage", () => {
    const decoded = decodePreferences({
      followUpBehavior: "steer",
      themeMode: "dark",
      collapsedProjectGroups: ["a"],
      composerEnterBehavior: "sideways",
    });
    expect(decoded).toEqual(Result.succeed({ followUpBehavior: "steer", themeMode: "dark" }));
  });

  it("drops managed values of the wrong shape", () => {
    expect(
      decodePreferences({
        themeId: "no-such-theme",
        baseFontSize: "16",
        terminalFontSize: null,
        codeWordBreak: "yes",
        pullRequestMergeMethod: "rebase",
        projectGroupingMode: "flat",
        modelFavorites: [
          { provider: "codex", model: "gpt-5" },
          { provider: "", model: "missing-provider" },
          { provider: "claude", model: "  " },
          "not-an-object",
        ],
      }),
    ).toEqual(
      Result.succeed({
        terminalFontSize: null,
        pullRequestMergeMethod: "rebase",
        modelFavorites: [{ provider: "codex", model: "gpt-5" }],
      }),
    );
  });

  it("rejects files that are not a version 1 feed", () => {
    expect(Result.isFailure(decodeSettingsFeed("not json"))).toBe(true);
    expect(
      Result.isFailure(decodeSettingsFeed(JSON.stringify({ version: 2, preferences: {} }))),
    ).toBe(true);
    expect(Result.isFailure(decodeSettingsFeed(JSON.stringify({ version: 1 })))).toBe(true);
    expect(Result.isFailure(decodePreferences([]))).toBe(true);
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
