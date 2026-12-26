import {
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageProviderKind,
  type UsageSummary,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import {
  usageEnvironmentProgress,
  usageLoadingState,
  usageProgress,
} from "./usageProgress.ts";

const connecting = {
  label: "a",
  isConnected: false,
  isConnecting: true,
  isPending: false,
  error: null,
  summary: {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-09-05T12:00:00Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-09-05"),
    untilDay: UsageDay.make("2026-09-05"),
    buckets: [],
    sources: [],
    pricing: { status: "fresh" as const, source: "test", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
  },
};

describe("usageProgress", () => {
  it("dims last reported usage while its environment first connects", () => {
    const options = { providerLabel: (provider: UsageProviderKind) => provider };
    expect(usageEnvironmentProgress(connecting)).toEqual({ phase: "stale" });
    expect(usageProgress([connecting], options)).toEqual({ dimmed: true, label: "Updating…" });
    expect(
      usageEnvironmentProgress({ ...connecting, isConnecting: false, isPending: true }),
    ).toEqual({ phase: "inactive" });
    expect(usageEnvironmentProgress({ ...connecting, summary: null })).toEqual({
      phase: "inactive",
    });
  });
});

function summary(refreshing: readonly UsageProviderKind[] = []): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-09-05T12:00:00Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-09-05"),
    untilDay: UsageDay.make("2026-09-05"),
    buckets: [],
    sources: (["codex", ...refreshing] as const).map((provider) => ({
      fingerprint: { hostId: "host", provider, resolvedHomePath: "/home", volumeId: "1:1" },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
      ...(provider === "codex" ? {} : { refreshing: true as const }),
    })),
    pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
  };
}

function environment(
  label: string,
  overrides: Partial<{ isPending: boolean; summary: UsageSummary | null }> = {},
) {
  return {
    label,
    isConnected: true,
    isConnecting: false,
    isPending: false,
    error: null,
    summary: summary(),
    ...overrides,
  };
}

describe("usageLoadingState", () => {
  it("keeps reported totals readable while another environment is scanning", () => {
    const scanning = environment("slow", { summary: null, isPending: true });
    expect(usageLoadingState([scanning, environment("ready")])).toEqual({
      partial: false,
      everyProvider: false,
      providers: new Set(),
    });
    expect(usageLoadingState([scanning]).everyProvider).toBe(true);
  });

  it("only dims identified providers while refreshing saved totals", () => {
    const cached = environment("cached", { isPending: true });
    expect(usageLoadingState([cached]).everyProvider).toBe(false);
    expect(usageLoadingState([cached], true).everyProvider).toBe(false);
    expect(
      usageLoadingState([
        cached,
        environment("slow", { isPending: true, summary: summary(["cursor"]) }),
      ]),
    ).toEqual({ partial: true, everyProvider: false, providers: new Set(["cursor"]) });
  });
});
