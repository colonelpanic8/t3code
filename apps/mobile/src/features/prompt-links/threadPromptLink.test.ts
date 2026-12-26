import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  applied: [] as { draftKey: string; text: string }[],
  sent: [] as { threadId: string; text: string }[],
  root: undefined as NavigationState | undefined,
  detailOpens: 0,
}));

vi.mock("../../components/ui/Dialog", () => ({ alert: () => {} }));
vi.mock("./prompt-link-actions", () => ({
  applyLinkedPromptToThreadDraft: async (draftKey: string, prompt: { text: string }) => {
    fixture.applied.push({ draftKey, text: prompt.text });
  },
  sendLinkedPromptToThread: async (target: { threadId: string }, prompt: { text: string }) => {
    fixture.sent.push({ threadId: target.threadId, text: prompt.text });
  },
}));
vi.mock("../../native/android-intents", () => ({ isLaunchedFromHistory: () => false }));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.success({})) };
});
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: { getRootState: () => fixture.root },
}));
vi.mock("../../state/atom-registry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});
vi.mock("../../state/threads", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const shell = Atom.make<object | null>(null);
  const detailSource = Atom.make(AsyncResult.success({ data: Option.none() }));
  // Computing the real detail atom opens the thread's server stream.
  const detail = Atom.make((get) => {
    fixture.detailOpens += 1;
    return get(detailSource);
  });
  return {
    environmentThreadShells: { threadShellAtom: () => shell },
    environmentThreads: { stateAtom: () => detail },
    fixtureShell: shell,
    fixtureDetail: detail,
    fixtureDetailSource: detailSource,
  };
});

const { appAtomRegistry } = await import("../../state/atom-registry");
const { fixtureDetailSource, fixtureShell } = (await import("../../state/threads")) as unknown as {
  fixtureShell: Atom.Writable<object | null>;
  fixtureDetail: Atom.Atom<unknown>;
  fixtureDetailSource: Atom.Writable<AsyncResult.AsyncResult<{ data: Option.Option<object> }>>;
};
const { mobilePreferencesAtom } = (await import("../../state/preferences")) as unknown as {
  mobilePreferencesAtom: Atom.Writable<
    AsyncResult.AsyncResult<{ linkPromptSendEnabled?: boolean }>
  >;
};
const { resolvePendingThreadPromptLink, takeThreadPromptLink } = await import("./threadPromptLink");

function setup() {
  fixture.applied.length = 0;
  fixture.sent.length = 0;
  fixture.root = undefined;
  appAtomRegistry.reset();
  appAtomRegistry.set(fixtureShell, null);
  appAtomRegistry.set(fixtureDetailSource, AsyncResult.success({ data: Option.none() }));
  appAtomRegistry.set(mobilePreferencesAtom, AsyncResult.success({}));
  fixture.detailOpens = 0;
}

const threadParams = { environmentId: "env-1", threadId: "thread-1" };

function linkedState(prompt = "Fix the bug"): PartialState<NavigationState> {
  return { routes: [{ name: "Thread", params: { ...threadParams, prompt } }] };
}

function stack(routes: NavigationState["routes"]): NavigationState {
  return {
    key: "root",
    index: routes.length - 1,
    routeNames: routes.map((route) => route.name),
    routes,
    stale: false,
    type: "stack",
  };
}

const threadRoute = stack([{ key: "thread", name: "Thread", params: threadParams }]);

describe("takeThreadPromptLink", () => {
  it("fills the draft once the linked thread shows on its screen", () => {
    setup();
    takeThreadPromptLink(linkedState());
    fixture.root = threadRoute;
    resolvePendingThreadPromptLink(threadRoute);
    expect(fixture.applied).toEqual([]);

    appAtomRegistry.set(fixtureShell, { id: "thread-1" });
    expect(fixture.applied).toEqual([{ draftKey: expect.any(String), text: "Fix the bug" }]);
    appAtomRegistry.set(fixtureShell, { id: "thread-1", title: "renamed" });
    expect(fixture.applied).toHaveLength(1);
  });

  it("queues a send=1 prompt once preferences load with sending from links on", () => {
    setup();
    appAtomRegistry.set(mobilePreferencesAtom, AsyncResult.initial());
    takeThreadPromptLink({
      routes: [{ name: "Thread", params: { ...threadParams, prompt: "Fix the bug", send: "1" } }],
    });
    fixture.root = threadRoute;
    appAtomRegistry.set(fixtureShell, { id: "thread-1" });
    resolvePendingThreadPromptLink(threadRoute);
    expect(fixture.sent).toEqual([]);

    appAtomRegistry.set(
      mobilePreferencesAtom,
      AsyncResult.success({ linkPromptSendEnabled: true }),
    );
    expect(fixture.sent).toEqual([{ threadId: "thread-1", text: "Fix the bug" }]);
    expect(fixture.applied).toEqual([]);
  });

  it("drafts a send=1 prompt while sending from links is off", () => {
    setup();
    takeThreadPromptLink({
      routes: [{ name: "Thread", params: { ...threadParams, prompt: "Fix the bug", send: "1" } }],
    });
    fixture.root = threadRoute;
    appAtomRegistry.set(fixtureShell, { id: "thread-1" });
    resolvePendingThreadPromptLink(threadRoute);
    expect(fixture.sent).toEqual([]);
    expect(fixture.applied).toEqual([{ draftKey: expect.any(String), text: "Fix the bug" }]);
  });
});
