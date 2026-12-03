import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  type KindMemory,
  reconcileSnoozeDraft,
  rememberKind,
  sortSnoozeRows,
  withWhen,
} from "./SnoozePresetsSettings.logic";

describe("reconcileSnoozeDraft", () => {
  it("keeps the draft while our own writes echo back in order", () => {
    expect(reconcileSnoozeDraft(["a", "b"], "a")).toEqual({ adopt: false, pending: ["b"] });
    expect(reconcileSnoozeDraft(["b"], "b")).toEqual({ adopt: false, pending: [] });
  });

  it("adopts a value from elsewhere, even one this editor wrote earlier", () => {
    expect(reconcileSnoozeDraft(["b"], "c")).toEqual({ adopt: true });
    // "a" was written and acknowledged before; seeing it again means someone restored it.
    expect(reconcileSnoozeDraft([], "a")).toEqual({ adopt: true });
  });

  it("acknowledges every earlier write when a later one echoes", () => {
    expect(reconcileSnoozeDraft(["a", "b", "a"], "b")).toEqual({ adopt: false, pending: ["a"] });
  });
});

describe("sortSnoozeRows", () => {
  it("orders rows by wake time and puts a passed today option last", () => {
    // 16:00 local, so 20 hours wakes tomorrow and today 09:00 has passed.
    const now = new Date(2026, 9, 28, 16, 0);
    const sorted = sortSnoozeRows(
      [
        { kind: "after", minutes: 20 * 60 },
        { kind: "at", day: "today", time: "09:00" },
        { kind: "at", day: "today", time: "18:00" },
        { kind: "after", minutes: 60 },
      ],
      ["20h", "passed", "evening", "1h"],
      now,
    );
    expect(sorted.keys).toEqual(["1h", "evening", "20h", "passed"]);
  });
});

describe("withWhen", () => {
  it("switches kinds keeping the time of day and each kind's last value", () => {
    let memory: KindMemory = { minutes: 60, days: 2, time: "09:00" };
    const choose = (preset: SnoozePresetSetting, when: string) => {
      const next = withWhen(preset, when, memory)!;
      if (next.kind !== preset.kind) memory = rememberKind(memory, preset);
      return next;
    };
    expect(choose({ kind: "at", day: "friday", time: "18:30" }, "days")).toEqual({
      kind: "days",
      days: 2,
      time: "18:30",
    });
    expect(choose({ kind: "days", days: 5, time: "18:30" }, "after")).toEqual({
      kind: "after",
      minutes: 60,
    });
    expect(choose({ kind: "after", minutes: 90 }, "days")).toEqual({
      kind: "days",
      days: 5,
      time: "18:30",
    });
    expect(choose({ kind: "days", days: 5, time: "18:30" }, "monday")).toEqual({
      kind: "at",
      day: "monday",
      time: "18:30",
    });
  });
});
