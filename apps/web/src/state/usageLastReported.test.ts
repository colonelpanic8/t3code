import type {
  EnvironmentConnectionPhase,
  EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import { usageSummaryInput } from "@t3tools/client-runtime/state/usage";
import { usageEnvironmentProgress } from "@t3tools/client-runtime/state/usage-progress";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UsageDay, USAGE_CONTRACT_VERSION, type UsageSummary } from "@t3tools/contracts/usage";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { usageByWindowAtom } from "./usage";

const input = {
  sinceDay: UsageDay.make("2026-10-14"),
  untilDay: UsageDay.make("2026-10-14"),
  timeZone: "UTC",
};
const environmentId = EnvironmentId.make("remote");
const summary: UsageSummary = {
  ...input,
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-10-14T12:00:00Z",
  buckets: [],
  sources: [],
  pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 1,
};
const session = AsyncResult.success({
  authenticated: true,
  scopes: [AuthDiagnosticsReadScope],
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
} as const);
const usageQuery = serverEnvironment.usageSummary({
  environmentId,
  input: usageSummaryInput(input, undefined),
});
const registries: AtomRegistry.AtomRegistry[] = [];
afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
});

function presentations(phase: EnvironmentConnectionPhase) {
  return new Map([
    [
      environmentId,
      {
        entry: { target: { label: "Remote" } },
        connection: { phase, error: null, traceId: null },
      } as unknown as EnvironmentPresentation,
    ],
  ]);
}

describe("restored usage from an environment that is not connected", () => {
  function statusWith(
    phase: EnvironmentConnectionPhase,
    // A persisted summary settles while its environment cannot answer.
    result: AsyncResult.AsyncResult<UsageSummary, Error> = AsyncResult.success(summary),
  ) {
    const registry = AtomRegistry.make({
      initialValues: [
        [environmentPresentations.presentationsAtom, presentations(phase)],
        [environmentSession.sessionStateAtom(environmentId), session],
        [serverEnvironment.usageModelFilterAtom(environmentId), undefined],
        [usageQuery, result],
      ],
    });
    registries.push(registry);
    const atom = usageByWindowAtom(JSON.stringify(input));
    registry.mount(atom);
    return registry.get(atom)[0]!;
  }

  it("reads as stale, not failed, while its environment first connects", () => {
    const connecting = statusWith("connecting");
    expect(connecting).toMatchObject({
      isPending: false,
      isConnected: false,
      isConnecting: true,
      error: null,
      summary,
    });
    expect(usageEnvironmentProgress(connecting)).toEqual({ phase: "stale" });

    const refetching = statusWith("connected", AsyncResult.waiting(AsyncResult.success(summary)));
    expect(refetching).toMatchObject({ isPending: true, error: null, summary });
    expect(usageEnvironmentProgress(refetching)).toEqual({ phase: "stale" });
  });

  it("stays out of the failed list without holding progress while it retries", () => {
    const status = statusWith("reconnecting");
    expect(status).toMatchObject({ isConnecting: false, error: null, summary });
    expect(usageEnvironmentProgress(status)).toEqual({ phase: "inactive" });
  });

  it("reports as not connected once no connection attempt runs", () => {
    const status = statusWith("offline");
    expect(status).toMatchObject({
      isPending: false,
      error: "This environment is not connected. Totals include its last reported usage.",
      summary,
    });
    expect(usageEnvironmentProgress(status)).toEqual({ phase: "inactive" });
  });
});
