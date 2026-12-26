import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { usageEnvironmentProgress } from "@t3tools/client-runtime/state/usage-progress";
import { UsageDay, USAGE_CONTRACT_VERSION, type UsageSummary } from "@t3tools/contracts/usage";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { environmentUsageReport } from "./usageReport";

const summary: UsageSummary = {
  sinceDay: UsageDay.make("2026-10-14"),
  untilDay: UsageDay.make("2026-10-14"),
  timeZone: "UTC",
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-10-14T12:00:00Z",
  buckets: [],
  sources: [],
  pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 1,
};

function report(
  phase: EnvironmentConnectionPhase,
  result: AsyncResult.AsyncResult<UsageSummary, Error>,
) {
  const status = {
    label: "Remote",
    ...environmentUsageReport({ phase, error: null, traceId: null }, result),
  };
  return { status, progress: usageEnvironmentProgress(status) };
}

describe("usage from an environment that is not connected", () => {
  it.each(["available", "connecting", "reconnecting", "offline", "error"] as const)(
    "does not count an unanswered %s environment as scanning",
    (phase) => {
      const { status, progress } = report(phase, AsyncResult.initial(true));
      expect(status).toMatchObject({ isPending: false, summary: null });
      expect(status.error).not.toBeNull();
      expect(progress).toEqual({ phase: "inactive" });
    },
  );

  it("resumes scanning on connection", () => {
    expect(report("connected", AsyncResult.initial(true)).status).toMatchObject({
      isPending: true,
      error: null,
    });
    expect(report("connected", AsyncResult.success(summary)).status).toMatchObject({
      isPending: false,
      error: null,
      summary,
    });
  });

  it("dims restored usage while its environment first connects", () => {
    const connecting = report("connecting", AsyncResult.success(summary));
    expect(connecting.status).toMatchObject({
      isPending: false,
      isConnecting: true,
      error: null,
      summary,
    });
    expect(connecting.progress).toEqual({ phase: "stale" });

    const refetching = report("connected", AsyncResult.waiting(AsyncResult.success(summary)));
    expect(refetching.status).toMatchObject({ isPending: true, error: null, summary });
    expect(refetching.progress).toEqual({ phase: "stale" });
  });

  it("keeps last reported usage without holding progress while it retries", () => {
    const { status, progress } = report(
      "reconnecting",
      AsyncResult.waiting(AsyncResult.success(summary)),
    );
    expect(status).toMatchObject({ isPending: false, error: null, summary });
    expect(progress).toEqual({ phase: "inactive" });
  });

  it("reports last reported usage once no connection attempt runs", () => {
    const { status, progress } = report("offline", AsyncResult.success(summary));
    expect(status).toMatchObject({
      isPending: false,
      error: "This environment is not connected.",
      summary,
    });
    expect(progress).toEqual({ phase: "inactive" });
  });
});
