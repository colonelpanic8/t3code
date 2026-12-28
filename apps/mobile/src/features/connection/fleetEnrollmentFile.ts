import { FLEET_ENROLLMENT_MAX_BYTES } from "@t3tools/shared/fleetEnrollment";
import * as Result from "effect/Result";
import { getMessages, mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { isAgeEncryptedFile } from "./fleetEnrollmentKey";
import type { FleetEnrollmentUrl } from "./fleetEnrollmentLink";

const DOWNLOAD_TIMEOUT_MS = 15_000;
// Armor grows the plaintext by about a third, plus one stanza per recipient.
export const FLEET_ENROLLMENT_FILE_MAX_BYTES = 2 * FLEET_ENROLLMENT_MAX_BYTES;

interface CacheFile {
  readonly open: () => {
    readonly readBytes: (length: number) => Promise<Uint8Array>;
    readonly close: () => void;
  };
  readonly delete: () => void;
}

export interface FleetEnrollmentFileDeps {
  readonly pickDocument: () => Promise<
    | { readonly canceled: true }
    | { readonly canceled: false; readonly assets: ReadonlyArray<{ readonly uri: string }> }
  >;
  readonly openCacheFile: (uri: string) => Promise<CacheFile>;
  readonly fetch: (
    url: string,
    init: { readonly signal: AbortSignal },
  ) => Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly body: ReadableStream<Uint8Array> | null;
  }>;
}

const nativeDeps: FleetEnrollmentFileDeps = {
  pickDocument: async () => {
    const { getDocumentAsync } = await import("expo-document-picker");
    return getDocumentAsync({ copyToCacheDirectory: true });
  },
  openCacheFile: async (uri) => {
    const { File, FileMode } = await import("expo-file-system");
    const file = new File(uri);
    return { open: () => file.open(FileMode.ReadOnly), delete: () => file.delete() };
  },
  fetch: async (url, init) => {
    const { fetch } = await import("expo/fetch");
    return fetch(url, init);
  },
};

/**
 * Lets the user pick an encrypted fleet enrollment. Reads stop one byte past
 * the size limit, so an oversized pick is never loaded whole. Resolves null
 * when the user cancels.
 */
export async function pickFleetEnrollmentFile(
  deps: FleetEnrollmentFileDeps = nativeDeps,
): Promise<Result.Result<Uint8Array, string> | null> {
  const m = await getMessages();
  const endHandoff = beginForegroundHandoff();
  let uri: string;
  try {
    const picked = await deps.pickDocument();
    if (picked.canceled) return null;
    const asset = picked.assets[0];
    if (asset === undefined) return null;
    uri = asset.uri;
  } catch {
    return Result.fail(m(msg("Could not open the file picker.")));
  } finally {
    endHandoff();
  }

  let bytes: Uint8Array;
  try {
    bytes = await readAndDeleteCacheCopy(
      await deps.openCacheFile(uri),
      FLEET_ENROLLMENT_FILE_MAX_BYTES + 1,
    );
  } catch {
    return Result.fail(m(msg("Could not read that file.")));
  }
  return checkFleetEnrollmentFile(bytes, m);
}

/**
 * Downloads a fleet file from an enrollment link. Content-Length is not
 * trusted: reading stops one byte past the size limit.
 */
export async function downloadFleetEnrollmentFile(
  url: FleetEnrollmentUrl,
  deps: FleetEnrollmentFileDeps = nativeDeps,
): Promise<Result.Result<Uint8Array, string>> {
  const m = await getMessages();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await deps.fetch(url, { signal: controller.signal });
    if (!response.ok) {
      // An unread error body holds the connection open until GC otherwise.
      void response.body?.cancel().catch(() => undefined);
      return Result.fail(
        m(msg`Could not download the fleet file (HTTP ${{ status: response.status }}).`),
      );
    }
    return checkFleetEnrollmentFile(
      await readStream(response.body, FLEET_ENROLLMENT_FILE_MAX_BYTES + 1),
      m,
    );
  } catch {
    return Result.fail(
      controller.signal.aborted
        ? m(msg("Downloading the fleet file timed out."))
        : m(msg("Could not download the fleet file.")),
    );
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Accepts an age file still to be decrypted. Sources read at most one byte
 * past `FLEET_ENROLLMENT_FILE_MAX_BYTES`, which this rejects.
 */
export function checkFleetEnrollmentFile(
  bytes: Uint8Array,
  resolve: MessageResolver = mSource,
): Result.Result<Uint8Array, string> {
  if (!isAgeEncryptedFile(bytes)) {
    return Result.fail(
      resolve(msg`That file is not an encrypted ${{ product: "T3 Code" }} fleet enrollment.`),
    );
  }
  return bytes.byteLength > FLEET_ENROLLMENT_FILE_MAX_BYTES
    ? Result.fail(resolve(msg("That fleet enrollment file is too large.")))
    : Result.succeed(bytes);
}

async function readAndDeleteCacheCopy(file: CacheFile, maxBytes: number): Promise<Uint8Array> {
  try {
    const reader = file.open();
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < maxBytes) {
        const chunk = await reader.readBytes(maxBytes - total);
        if (chunk.byteLength === 0) break;
        chunks.push(chunk);
        total += chunk.byteLength;
      }
      return joinChunks(chunks, total);
    } finally {
      reader.close();
    }
  } finally {
    file.delete();
  }
}

export async function readStream(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value.subarray(0, maxBytes - total);
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return joinChunks(chunks, total);
}

function joinChunks(chunks: ReadonlyArray<Uint8Array>, total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
