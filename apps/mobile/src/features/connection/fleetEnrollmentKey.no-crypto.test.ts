import { afterAll, describe, expect } from "vite-plus/test";

import { itDecryptsFleetEnrollmentFiles } from "./fleetEnrollmentKey.test-support";

const originalcrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
afterAll(() => {
  if (originalcrypto) Object.defineProperty(globalThis, "crypto", originalcrypto);
  else Reflect.deleteProperty(globalThis, "crypto");
});

// Hermes without any crypto global.
Reflect.deleteProperty(globalThis, "crypto");

describe("decrypting without a crypto global", () => {
  expect(globalThis.crypto).toBeUndefined();
  itDecryptsFleetEnrollmentFiles();
});
