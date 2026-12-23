// oxlint-disable effecttsgo/global-date -- A fixed instant keeps calendar-window assertions deterministic.
import { describe, expect, it, vi } from "vite-plus/test";
import type { UsageSource } from "@t3tools/contracts/usage";

import {
  USAGE_ALL_TIME_DAYS,
  formatRelativeHourShort,
  formatTokens,
  makeWindow,
  msUntilNextLocalDay,
  startOfLocalDay,
  usageSourceMessages,
  usageWindowDays,
  windowForToday,
} from "./usageFormat.ts";

function malformedSource(count: number, overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "demo-host",
      provider: "codex",
      resolvedHomePath: "/demo/codex",
      volumeId: "demo-volume",
    },
    status: "partial",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: count,
    distinctSessions: 1,
    message: `${count} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
    ...overrides,
  };
}

describe("usage source messages", () => {
  it("combines different skipped-record counts into one warning", () => {
    const codex = malformedSource(1);
    const claude = malformedSource(11, {
      fingerprint: { ...codex.fingerprint, provider: "claude", resolvedHomePath: "/demo/claude" },
    });

    expect(usageSourceMessages([codex, claude])).toEqual([
      "12 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });
});

describe("token formatting", () => {
  it("uses the app language's decimal separator and keeps English unchanged", () => {
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n))).toEqual([
      "1.50K",
      "1.25M",
      "12.3K",
      "1M",
    ]);
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n, "de"))).toEqual([
      "1,50K",
      "1,25M",
      "12,3K",
      "1M",
    ]);
  });

  it("rounds halfway values up in every unit", () => {
    expect(
      [2_665, 2_675, 10_350, 100_500, 10_350_000, 999_500, -10_350].map((n) => formatTokens(n)),
    ).toEqual(["2.67K", "2.68K", "10.4K", "101K", "10.4M", "1M", "-10.4K"]);
  });
});

describe("hourly usage formatting", () => {
  it("uses ISO day keys when Intl formats Canadian dates month first", () => {
    const DateTimeFormat = Intl.DateTimeFormat;
    using _legacyFormat = vi
      .spyOn(Intl, "DateTimeFormat")
      .mockImplementation(function (locale, options) {
        return new DateTimeFormat(locale === "en-CA" ? "en-US" : locale, options);
      });

    const now = new Date(2026, 7, 11, 12, 37);
    expect(makeWindow(2, now)).toMatchObject({
      sinceDay: "2026-08-10",
      untilDay: "2026-08-11",
    });
    expect(makeWindow(1, now, "hour")).toMatchObject({
      sinceDay: "2026-08-10",
      untilDay: "2026-08-11",
    });
    expect(
      formatRelativeHourShort(
        "2026-08-11T00:00:00Z",
        "2026-08-11T08:00:00Z",
        "America/Los_Angeles",
      ),
    ).toBe("5 PM yesterday");
  });

  it("builds an exact minute-aligned 24-hour request", () => {
    const window = makeWindow(1, new Date("2026-08-11T12:37:42.123Z"), "hour");

    expect(window.resolution).toBe("hour");
    expect(window.sinceTime).toBe("2026-08-10T12:37:00.000Z");
    expect(window.untilTime).toBe("2026-08-11T12:37:00.000Z");
  });
});
describe("usageWindowDays", () => {
  const now = new Date("2026-11-07T12:00:00Z");

  it("keeps every day of a bounded window, empty or not", () => {
    const window = makeWindow(7, now);
    expect(usageWindowDays(window, ["2026-11-06"])).toEqual([
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-07",
    ]);
  });

  it("starts an all-time window at its first day with usage", () => {
    const window = makeWindow(USAGE_ALL_TIME_DAYS, now);
    expect(usageWindowDays(window, ["2026-11-06", "2026-11-04", "2026-11-05"])).toEqual([
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-07",
    ]);
    expect(usageWindowDays(window, [])).toEqual(["2026-11-07"]);
  });
});

describe("local day boundaries", () => {
  it("measures to the next local midnight, including days daylight saving shortens", () => {
    try {
      vi.stubEnv("TZ", "America/New_York");
      expect(msUntilNextLocalDay(new Date("2026-10-14T23:59:00-04:00"))).toBe(60_000);
      expect(msUntilNextLocalDay(new Date("2026-10-14T00:00:00-04:00"))).toBe(86_400_000);
      // New York springs forward on 2026-03-08, a 23-hour day.
      expect(msUntilNextLocalDay(new Date("2026-03-08T00:00:00-05:00"))).toBe(23 * 3_600_000);
      expect(startOfLocalDay(new Date("2026-10-14T03:30:00Z")).toISOString()).toBe(
        "2026-10-13T04:00:00.000Z",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("re-anchors a window to the new local day once midnight passes", () => {
    try {
      vi.stubEnv("TZ", "America/New_York");
      const lateEvening = new Date("2026-10-14T23:59:30-04:00");
      const afterMidnight = new Date(lateEvening.getTime() + msUntilNextLocalDay(lateEvening));
      expect(makeWindow(7, lateEvening)).toMatchObject({
        sinceDay: "2026-10-08",
        untilDay: "2026-10-14",
      });
      expect(makeWindow(7, afterMidnight)).toMatchObject({
        sinceDay: "2026-10-09",
        untilDay: "2026-10-15",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the current window until a wake or focus lands on a new day", () => {
    try {
      vi.stubEnv("TZ", "America/New_York");
      const week = makeWindow(7, new Date("2026-10-14T09:00:00-04:00"));
      const rolling = makeWindow(1, new Date("2026-10-14T09:00:00-04:00"), "hour");
      const sameDay = new Date("2026-10-14T21:30:00-04:00");
      expect(windowForToday(week, 7, sameDay)).toBe(week);
      expect(windowForToday(rolling, 1, sameDay)).toBe(rolling);
      const nextMorning = new Date("2026-10-15T07:00:00-04:00");
      expect(windowForToday(week, 7, nextMorning)).toMatchObject({
        sinceDay: "2026-10-09",
        untilDay: "2026-10-15",
        resolution: "day",
      });
      expect(windowForToday(rolling, 1, nextMorning)).toMatchObject({
        sinceTime: "2026-10-14T11:00:00.000Z",
        untilTime: "2026-10-15T11:00:00.000Z",
        resolution: "hour",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
