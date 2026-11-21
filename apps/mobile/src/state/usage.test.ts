import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { usageEnvironmentProgress } from "@t3tools/client-runtime/state/usage-progress";
import {
  EnvironmentId,
  UsageDay,
  USAGE_CONTRACT_VERSION,
  type UsageSummary,
} from "@t3tools/contracts";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const { AuthDiagnosticsReadScope } = await import("@t3tools/contracts");
  return {
    // A grant cached from an earlier connection outlives a disconnect.
    session: Atom.make(
      AsyncResult.success({
        authenticated: true,
        scopes: [AuthDiagnosticsReadScope],
        auth: {
          policy: "remote-reachable",
          bootstrapMethods: ["one-time-token"],
          sessionMethods: ["bearer-access-token"],
          sessionCookieName: "t3_session",
        },
      }),
    ),
    presentationsAtom: Atom.make(
      new Map<
        string,
        {
          entry: { target: { label: string } };
          connection: { phase: EnvironmentConnectionPhase; error: null; traceId: null };
        }
      >(),
    ),
    query: Atom.make<AsyncResult.AsyncResult<UsageSummary, Error>>(AsyncResult.initial(true)),
    providers: Atom.make(null),
    usageModelFilter: Atom.make(undefined),
    config: Atom.make(null),
  };
});
vi.mock("./atom-registry", () => ({ appAtomRegistry: null }));
vi.mock("../features/home/home-route-visibility", () => ({ useAtomValueWhileVisible: () => null }));
vi.mock("./presentation", () => ({ environmentPresentations: mocks }));
vi.mock("./session", () => ({
  environmentSession: { sessionStateAtom: () => mocks.session },
  readEnvironmentScope: () => true,
  sessionHasScope: () => false,
}));
vi.mock("./server", () => ({
  serverEnvironment: {
    usageSummary: () => mocks.query,
    providersValueAtom: () => mocks.providers,
    usageModelFilterAtom: () => mocks.usageModelFilter,
    configValueAtom: () => mocks.config,
  },
}));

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
const registries: AtomRegistry.AtomRegistry[] = [];
afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
});

function presentations(phase: EnvironmentConnectionPhase) {
  return new Map([
    [
      environmentId,
      { entry: { target: { label: "Remote" } }, connection: { phase, error: null, traceId: null } },
    ],
  ]);
}

function mountWith(
  phase: EnvironmentConnectionPhase,
  query: AsyncResult.AsyncResult<UsageSummary, Error>,
) {
  const registry = AtomRegistry.make({
    initialValues: [
      [mocks.presentationsAtom, presentations(phase)],
      [mocks.query, query],
    ],
  });
  registries.push(registry);
  const atom = usageByWindowAtom(JSON.stringify(input));
  registry.mount(atom);
  return {
    status: () => registry.get(atom)[0]!,
    setPhase: (next: EnvironmentConnectionPhase) =>
      registry.set(mocks.presentationsAtom, presentations(next)),
    setQuery: (next: AsyncResult.AsyncResult<UsageSummary, Error>) =>
      registry.set(mocks.query, next),
  };
}

describe("usage from an environment that is not connected", () => {
  it.each(["available", "connecting", "reconnecting", "offline", "error"] as const)(
    "does not count an unanswered %s environment as scanning",
    (phase) => {
      const { status } = mountWith(phase, AsyncResult.initial(true));
      expect(status()).toMatchObject({ isPending: false, summary: null });
      expect(status().error).not.toBeNull();
      expect(usageEnvironmentProgress(status())).toEqual({ phase: "inactive" });
    },
  );

  it("resumes scanning on connection", () => {
    const { status, setPhase, setQuery } = mountWith("reconnecting", AsyncResult.initial(true));
    setPhase("connected");
    expect(status()).toMatchObject({ isPending: true, error: null });
    setQuery(AsyncResult.success(summary));
    expect(status()).toMatchObject({ isPending: false, error: null, summary });
  });

  it("dims restored usage while its environment first connects", () => {
    const { status, setPhase, setQuery } = mountWith("connecting", AsyncResult.success(summary));
    expect(status()).toMatchObject({ isPending: false, isConnecting: true, error: null, summary });
    expect(usageEnvironmentProgress(status())).toEqual({ phase: "stale" });

    setPhase("connected");
    setQuery(AsyncResult.waiting(AsyncResult.success(summary)));
    expect(status()).toMatchObject({ isPending: true, error: null, summary });
    expect(usageEnvironmentProgress(status())).toEqual({ phase: "stale" });
  });

  it("keeps last reported usage without holding progress while it retries", () => {
    const { status } = mountWith("reconnecting", AsyncResult.waiting(AsyncResult.success(summary)));
    expect(status()).toMatchObject({ isPending: false, error: null, summary });
    expect(usageEnvironmentProgress(status())).toEqual({ phase: "inactive" });
  });

  it("reports last reported usage once no connection attempt runs", () => {
    const { status } = mountWith("offline", AsyncResult.success(summary));
    expect(status()).toMatchObject({
      isPending: false,
      error: "This environment is not connected.",
      summary,
    });
    expect(usageEnvironmentProgress(status())).toEqual({ phase: "inactive" });
  });
});
