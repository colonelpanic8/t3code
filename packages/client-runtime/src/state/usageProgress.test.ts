import { USAGE_CONTRACT_VERSION, UsageDay, type UsageProviderKind } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { usageEnvironmentProgress, usageProgress } from "./usageProgress.ts";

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
