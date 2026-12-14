import { decodeFleetEnrollment } from "@t3tools/shared/fleetEnrollment";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  decryptFleetEnrollmentFile,
  importEnrollmentIdentity,
  isAgeEncryptedFile,
  loadEnrollmentIdentity,
  removeEnrollmentIdentity,
} from "./fleetEnrollmentKey";
import {
  failureReason,
  fixture,
  fixtureText,
  itDecryptsFleetEnrollmentFiles,
  makeMemoryIdentityStore,
  phoneIdentity,
  run,
} from "./fleetEnrollmentKey.test-support";

const phoneRecipient = fixtureText("phone.pub").trim();

describe("decrypting with WebCrypto", () => {
  const store = makeMemoryIdentityStore();
  itDecryptsFleetEnrollmentFiles(store);

  it("yields a document the shared decoder accepts", async () => {
    const result = await run(decryptFleetEnrollmentFile(fixture("mixed.age"), store));
    const enrollment = Result.isSuccess(result) ? decodeFleetEnrollment(result.success) : null;
    expect(
      enrollment !== null &&
        Result.isSuccess(enrollment) &&
        enrollment.success.environments.map((entry) => entry.environment.environmentId),
    ).toEqual(["fixture-alpha", "fixture-beta"]);
  });

  it("imports a whole age-keygen file and reports its recipient", async () => {
    await run(removeEnrollmentIdentity(store));
    const imported = await run(
      importEnrollmentIdentity(Redacted.make(fixtureText("phone-identity.txt")), store),
    );
    expect(Result.isSuccess(imported) && imported.success.recipient).toBe(phoneRecipient);
    const loaded = await run(loadEnrollmentIdentity(store));
    expect(Result.isSuccess(loaded) && Option.getOrNull(loaded.success)?.recipient).toBe(
      phoneRecipient,
    );
  });

  it("keeps the saved identity when an invalid one is pasted, without echoing it", async () => {
    const pasted = `${phoneIdentity.slice(0, -1)}Q`;
    const result = await run(importEnrollmentIdentity(Redacted.make(pasted), store));
    expect(failureReason(result)).toBe("invalid");
    expect(Result.isFailure(result) && JSON.stringify(result.failure)).not.toContain(pasted);
    expect(Result.isFailure(result) && result.failure.message).not.toContain(pasted.slice(16));
    expect(
      Result.isSuccess(await run(decryptFleetEnrollmentFile(fixture("mixed.age"), store))),
    ).toBe(true);
  });

  it("asks for an identity once it is removed", async () => {
    await run(removeEnrollmentIdentity(store));
    expect(await run(loadEnrollmentIdentity(store))).toEqual(Result.succeed(Option.none()));
    expect(failureReason(await run(decryptFleetEnrollmentFile(fixture("mixed.age"), store)))).toBe(
      "no-identity",
    );
  });

  it("tells age files from plain fleet files", () => {
    expect(isAgeEncryptedFile(fixture("mixed.age"))).toBe(true);
    expect(isAgeEncryptedFile(fixture("mixed.bin"))).toBe(true);
    expect(isAgeEncryptedFile(fixture("enrollment-plaintext.txt"))).toBe(false);
  });
});
