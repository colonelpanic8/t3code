import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { createEnvironmentCatalogAtoms } from "../src/state/connections.ts";
import { EnvironmentGroupPreferences } from "../src/state/environmentGroups.ts";
import { atomRegistry, awaitAtom, makeAtomRuntime } from "../testkit/story/Runner.ts";
import * as Story from "../testkit/story/Story.ts";

const { Connection } = Story;

describe("Spec: Environment Groups", () => {
  it.effect(
    "hides grouped machines from the client catalog without disconnecting or forgetting them",
    () => {
      const host = Story.Host.define("env-grouped", {
        label: "Family Box",
        httpBaseUrl: "https://grouped.example.test",
      });
      const connectionId = `bearer:${host.environmentId}:https://grouped.example.test`;

      return Story.make({ name: "environment-group-visibility", hosts: [host] })(
        Story.Client.registerBearer(host, { bearerToken: "tok-grouped" }),
        Story.Client.awaitConnected(host, { minGeneration: 1 }),
        Connection.remember(host),
        Story.do("toggle the group's session visibility", (state) =>
          Effect.gen(function* () {
            const runtime = yield* makeAtomRuntime(
              state,
              Layer.succeed(EnvironmentGroupPreferences, {
                load: Effect.succeed({
                  family: {
                    label: "Family",
                    environmentIds: [host.environmentId],
                    defaultVisible: false,
                  },
                }),
                save: Effect.fn("EnvironmentGroupPreferences.save")(() =>
                  Effect.die("Visibility must not save preferences"),
                ),
              }),
            );
            const atoms = createEnvironmentCatalogAtoms(runtime);
            const registry = yield* atomRegistry();
            const hidden = yield* awaitAtom(
              registry,
              atoms.catalogValueAtom,
              (catalog) => catalog.isReady,
            );
            expect(hidden.entries.size).toBe(0);
            expect(registry.get(atoms.unfilteredCatalogValueAtom).entries.size).toBe(1);

            yield* atoms.groups.setVisible.run(registry, { groupId: "family", visible: true });
            expect(registry.get(atoms.catalogValueAtom).entries.has(host.environmentId)).toBe(true);
            yield* atoms.groups.resetVisibility.run(registry, undefined);
            expect(registry.get(atoms.catalogValueAtom).entries.size).toBe(0);
          }),
        ),
        Story.Client.expectConnected(host),
        Connection.expectTransport(host, { socketCountUnchanged: true }),
        Connection.expectStorage(host, {
          disabled: false,
          bearerCredential: { connectionId, token: "tok-grouped" },
        }),
      );
    },
  );
});
