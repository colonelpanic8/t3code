import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { type KindMemory, rememberKind, withWhen } from "./SnoozePresetsSettings.logic";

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
