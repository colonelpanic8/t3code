import type {
  EnvironmentConnectionPhase,
  EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import { usageSummaryInput } from "@t3tools/client-runtime/state/usage";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UsageDay, USAGE_CONTRACT_VERSION, type UsageSummary } from "@t3tools/contracts/usage";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { usageByWindowAtom } from "./usage";

const input = {
  sinceDay: UsageDay.make("2026-09-04"),
  untilDay: UsageDay.make("2026-09-04"),
  timeZone: "UTC",
};
const environmentId = EnvironmentId.make("remote");
const summary: UsageSummary = {
  ...input,
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-09-04T12:00:00Z",
  buckets: [],
  sources: [],
  pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 1,
};
// A grant cached from an earlier connection outlives a disconnect.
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

function statusWith(
  phase: EnvironmentConnectionPhase,
  result: AsyncResult.AsyncResult<UsageSummary, Error>,
) {
  const registry = AtomRegistry.make({
    initialValues: [
      [
        environmentPresentations.presentationsAtom,
        new Map([
          [
            environmentId,
            {
              entry: { target: { label: "Remote" } },
              connection: { phase, error: null, traceId: null },
            } as unknown as EnvironmentPresentation,
          ],
        ]),
      ],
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

describe("usage connection state", () => {
  it.each(["available", "connecting", "reconnecting", "offline", "error"] as const)(
    "does not report an unanswered %s environment as scanning",
    (phase) => {
      const status = statusWith(phase, AsyncResult.initial(true));
      expect(status).toMatchObject({ isPending: false, summary: null });
      expect(status.error).not.toBeNull();
    },
  );

  it("scans once connected and clears the error when usage arrives", () => {
    expect(statusWith("connected", AsyncResult.initial(true))).toMatchObject({
      isPending: true,
      error: null,
    });
    expect(statusWith("connected", AsyncResult.success(summary))).toMatchObject({
      isPending: false,
      error: null,
      summary,
    });
  });

  it("keeps cached usage with an unavailable status through disconnection and recovery", () => {
    const refetching = AsyncResult.waiting(AsyncResult.success(summary));
    const disconnected = statusWith("reconnecting", refetching);
    expect(disconnected).toMatchObject({ isPending: false, summary });
    expect(disconnected.error).not.toBeNull();
    expect(statusWith("connected", refetching)).toMatchObject({
      isPending: true,
      error: null,
      summary,
    });
  });

  it("preserves the last successful summary when a connected rescan fails", () => {
    const status = statusWith(
      "connected",
      AsyncResult.failure(Cause.fail(new Error("scan failed")), {
        previousSuccess: Option.some(AsyncResult.success(summary)),
      }),
    );
    expect(status).toMatchObject({
      isPending: false,
      error: "This environment could not report usage.",
      summary,
    });
  });
});
