import * as Dialog from "../../components/ui/Dialog";
import {
  CommandId,
  MessageId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { buildNewThreadLink, type LinkedPrompt } from "@t3tools/shared/promptLinks";
import { getMessages, msg, type M } from "gt-react-native";

import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { uuidv4 } from "../../lib/uuid";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import {
  getComposerDraftSnapshot,
  replaceComposerDraftAttachments,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import {
  linkedThreadDraftAction,
  promptLinkNotice,
  type LinkedPromptSendBlock,
} from "./prompt-link-model";

export function showPromptLinkNotice(m: M, notice: string): void {
  Dialog.alert(m(msg("Prompt from a link")), notice);
}

function replaceDraftWithPrompt(draftKey: string, text: string): void {
  replaceComposerDraftAttachments(draftKey, []);
  setComposerDraftText(draftKey, text);
}

export async function applyLinkedPromptToThreadDraft(
  draftKey: string,
  prompt: LinkedPrompt,
  sendBlocked: LinkedPromptSendBlock | null = null,
): Promise<void> {
  const m = await getMessages();
  try {
    await waitForComposerDraftsLoaded();
  } catch {
    Dialog.alert(
      m(msg("Could not open link")),
      m(msg("Drafts could not be loaded, so the prompt was not added.")),
    );
    return;
  }
  const notice = promptLinkNotice({ hiddenCharacters: prompt.hiddenCharacters, sendBlocked }, m);
  const draft = getComposerDraftSnapshot(draftKey);
  const action = linkedThreadDraftAction(draft.text, prompt.text, draft.attachments.length > 0);
  if (action !== "ask") {
    if (action === "fill") replaceDraftWithPrompt(draftKey, prompt.text);
    showPromptLinkNotice(m, notice);
    return;
  }
  Dialog.alert(m(msg("Linked prompt ready. Replace draft?")), notice, [
    { text: m(msg("Keep mine")), style: "cancel" },
    {
      text: m(msg({ context: "verb, replaces the draft" })`Replace`),
      onPress: () => replaceDraftWithPrompt(draftKey, prompt.text),
    },
  ]);
}

export async function sendLinkedPromptToThread(
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  prompt: LinkedPrompt,
): Promise<void> {
  try {
    await enqueueThreadOutboxMessage({
      environmentId: target.environmentId,
      threadId: target.threadId,
      messageId: MessageId.make(uuidv4()),
      commandId: CommandId.make(uuidv4()),
      text: prompt.text,
      attachments: [],
      dispatchMode: "queue",
      createdAt: new Date().toISOString(),
    });
  } catch {
    const m = await getMessages();
    Dialog.alert(
      m(msg("Could not send link prompt")),
      m(msg("The prompt could not be queued. Try again.")),
    );
  }
}

export async function copyPromptLink(prompt: string): Promise<void> {
  const m = await getMessages();
  if (!(await tryCopyTextWithHaptic(buildNewThreadLink({ prompt }), { target: "prompt link" }))) {
    Dialog.alert(m(msg("Could not copy")), m(msg("Try again.")));
  }
}
