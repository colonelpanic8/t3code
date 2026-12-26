import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadTranscriptMarkdown } from "@t3tools/shared/threadTranscript";
import { type M, msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { orchestrationEnvironment } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";
import { type ClipboardTarget, writeTextToClipboard } from "./useCopyToClipboard";
import { useStableCallback } from "./useStableCallback";

const THREAD_MARKDOWN_CLIPBOARD_TARGET: ClipboardTarget = {
  target: "thread as Markdown",
  unavailableMessage: msg("Clipboard API is unavailable while copying thread as Markdown."),
  failureMessage: msg("Failed to copy thread as Markdown to the clipboard."),
};

function copyFailureToast(error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Failed to copy thread as Markdown")),
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

export function useCopyThreadMarkdown() {
  const m = useMessages();
  const loadThreadTranscript = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
  });
  return useStableCallback(async (threadRef: ScopedThreadRef) => {
    const result = await loadThreadTranscript({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) copyFailureToast(squashAtomCommandFailure(result), m);
      return;
    }
    try {
      const didCopy = await writeTextToClipboard(
        threadTranscriptMarkdown(result.value),
        THREAD_MARKDOWN_CLIPBOARD_TARGET,
      );
      if (!didCopy) return;
      toastManager.add({
        type: "success",
        title: m(msg("Thread copied as Markdown")),
        description: result.value.title,
      });
    } catch (error) {
      copyFailureToast(error, m);
    }
  });
}
