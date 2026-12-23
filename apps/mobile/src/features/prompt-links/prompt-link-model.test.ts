import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { describe, expect, it } from "vite-plus/test";

import {
  linkedThreadDraftAction,
  linkedThreadPromptDelivery,
  promptLinkRequestsSend,
  promptLinkSearchFromParams,
  stepPendingPromptLink,
} from "./prompt-link-model";

describe("promptLinkSearchFromParams", () => {
  it("round-trips decoded route params into the shared parser", () => {
    const search = promptLinkSearchFromParams({
      prompt: "Fix the bug & add tests = done?",
      repo: ["pingdotgg/t3code", "ignored/second"],
      provider: "codex",
      screen: "NewTask",
    });

    expect(parseNewThreadLink(search ?? "")).toEqual({
      ok: true,
      value: {
        kind: "new",
        prompt: { text: "Fix the bug & add tests = done?", hiddenCharacters: 0 },
        repository: {
          host: "github.com",
          path: "pingdotgg/t3code",
          url: "https://github.com/pingdotgg/t3code",
        },
        provider: "codex",
        model: null,
      },
    });
  });
});

describe("stepPendingPromptLink", () => {
  const waiting = "repo=t3tools%2Ft3code";

  it("holds a link on its screen until its target is ready, then resolves it once", () => {
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: false })).toEqual({
      pending: waiting,
      resolve: null,
    });
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: true })).toEqual({
      pending: null,
      resolve: waiting,
    });
  });
});

describe("linkedThreadDraftAction", () => {
  it("asks before replacing a draft that holds attachments, even with no or matching text", () => {
    expect(linkedThreadDraftAction("   ", "Hello", false)).toBe("fill");
    expect(linkedThreadDraftAction("Hello", "Hello", false)).toBe("keep");
    expect(linkedThreadDraftAction("", "Hello", true)).toBe("ask");
    expect(linkedThreadDraftAction("Hello", "Hello", true)).toBe("ask");
  });
});

describe("linkedThreadPromptDelivery", () => {
  const allowed = {
    sendRequested: true,
    sendEnabled: true,
    launchedFromHistory: false,
    hiddenCharacters: 0,
  };

  it("sends only when the link asks and the user opted in", () => {
    expect(linkedThreadPromptDelivery(allowed)).toEqual({ kind: "send" });
    expect(linkedThreadPromptDelivery({ ...allowed, sendRequested: false })).toEqual({
      kind: "draft",
      sendBlocked: null,
    });
    expect(linkedThreadPromptDelivery({ ...allowed, sendEnabled: false })).toEqual({
      kind: "draft",
      sendBlocked: "disabled",
    });
  });

  it("drafts a replayed launch or a prompt that hid characters", () => {
    expect(linkedThreadPromptDelivery({ ...allowed, launchedFromHistory: true })).toEqual({
      kind: "draft",
      sendBlocked: "reopened",
    });
    expect(linkedThreadPromptDelivery({ ...allowed, hiddenCharacters: 2 })).toEqual({
      kind: "draft",
      sendBlocked: "hidden-characters",
    });
  });
});

describe("promptLinkRequestsSend", () => {
  it.each(["send=1", "send=true", "send=YES"])("accepts %s", (search) => {
    expect(promptLinkRequestsSend(search)).toBe(true);
  });

  it.each(["", "send=0", "send=", "prompt=hi"])("rejects %s", (search) => {
    expect(promptLinkRequestsSend(search)).toBe(false);
  });
});
