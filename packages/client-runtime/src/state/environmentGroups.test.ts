import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentGroups } from "@t3tools/contracts/environmentGroups";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  createEnvironmentGroupAtoms,
  EnvironmentGroupPreferences,
  EnvironmentGroupsError,
  hiddenGroupEnvironmentIds,
} from "./environmentGroups.ts";

const familyId = EnvironmentId.make("family-machine");
const personalId = EnvironmentId.make("personal-machine");
const groups: EnvironmentGroups = {
  family: { label: "Family", environmentIds: [familyId], defaultVisible: false },
  personal: { label: "Personal", environmentIds: [personalId], defaultVisible: true },
};

const makeRegistry = Effect.acquireRelease(
  Effect.sync(() => AtomRegistry.make()),
  (registry) => Effect.sync(() => registry.dispose()),
);

const client = Effect.fn("TestEnvironmentGroups.client")(function* (options?: {
  readonly failSave?: boolean;
}) {
  let stored = groups;
  const saved: Array<EnvironmentGroups> = [];
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentGroupPreferences, {
      load: Effect.sync(() => stored),
      save: (next) =>
        options?.failSave
          ? Effect.fail(new EnvironmentGroupsError({ message: "Disk is read-only" }))
          : Effect.sync(() => {
              stored = next;
              saved.push(next);
              return next;
            }),
    }),
  );
  const atoms = createEnvironmentGroupAtoms(runtime);
  const registry = yield* makeRegistry;
  return { atoms, registry, saved };
});

describe("session environment group visibility", () => {
  it("applies defaults, leaves ungrouped machines alone, and allows all groups to be hidden", () => {
    expect(hiddenGroupEnvironmentIds(groups, new Map())).toEqual(new Set([familyId]));
    expect(hiddenGroupEnvironmentIds(groups, new Map([["personal", false]]))).toEqual(
      new Set([familyId, personalId]),
    );
    expect(hiddenGroupEnvironmentIds(groups, new Map([["family", true]]))).toEqual(new Set());
  });

  it.effect(
    "keeps overrides across navigation without saving them, and restores defaults next session",
    () =>
      Effect.gen(function* () {
        const { atoms, registry, saved } = yield* client();
        yield* AtomRegistry.getResult(registry, atoms.definitionsAtom);
        expect(registry.get(atoms.stateAtom).hiddenEnvironmentIds.has(familyId)).toBe(true);
        yield* atoms.setVisible.run(registry, { groupId: "family", visible: true });
        const unmount = registry.mount(atoms.stateAtom);
        unmount();
        expect(registry.get(atoms.stateAtom).hiddenEnvironmentIds.has(familyId)).toBe(false);
        expect(saved).toEqual([]);

        const nextSession = yield* makeRegistry;
        yield* AtomRegistry.getResult(nextSession, atoms.definitionsAtom);
        expect(nextSession.get(atoms.stateAtom).hiddenEnvironmentIds.has(familyId)).toBe(true);
        yield* atoms.resetVisibility.run(registry, undefined);
        expect(registry.get(atoms.stateAtom).hiddenEnvironmentIds.has(familyId)).toBe(true);
        expect(saved).toEqual([]);
      }),
  );

  it.effect("imports definitions while retaining only overrides for groups that still exist", () =>
    Effect.gen(function* () {
      const { atoms, registry, saved } = yield* client();
      yield* AtomRegistry.getResult(registry, atoms.definitionsAtom);
      yield* atoms.setVisible.run(registry, { groupId: "family", visible: true });
      yield* atoms.setVisible.run(registry, { groupId: "personal", visible: false });
      const next = { family: groups.family };
      const result = yield* Effect.exit(
        atoms.importDocument.run(registry, JSON.stringify({ version: 1, groups: next })),
      );
      expect(result._tag).toBe("Success");
      expect(saved).toEqual([next]);
      expect(registry.get(atoms.stateAtom).overrides).toEqual(new Map([["family", true]]));
      expect(registry.get(atoms.stateAtom).hiddenEnvironmentIds).toEqual(new Set());
    }),
  );

  it.effect("retains the current declaration and overrides when an import cannot be saved", () =>
    Effect.gen(function* () {
      const { atoms, registry } = yield* client({ failSave: true });
      yield* AtomRegistry.getResult(registry, atoms.definitionsAtom);
      yield* atoms.setVisible.run(registry, { groupId: "family", visible: true });
      const result = yield* Effect.exit(
        atoms.importDocument.run(registry, JSON.stringify({ version: 1, groups: {} })),
      );
      expect(result._tag).toBe("Failure");
      expect(registry.get(atoms.stateAtom).groups).toEqual(groups);
      expect(registry.get(atoms.stateAtom).overrides).toEqual(new Map([["family", true]]));
    }),
  );

  it.effect("rejects invalid declarations before saving", () =>
    Effect.gen(function* () {
      const { atoms, registry, saved } = yield* client();
      const result = yield* Effect.exit(
        atoms.importDocument.run(
          registry,
          JSON.stringify({
            version: 1,
            groups: { ...groups, duplicate: groups.family },
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
      expect(saved).toEqual([]);
    }),
  );
});
