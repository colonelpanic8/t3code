import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  matchesDefault: true,
  hasProfile: false,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

describe("resolveComposerControlsOwnership", () => {
  it("shows a labelled chip that owns composer.mode when the mode differs", () => {
    const result = resolveComposerControlsOwnership({ ...base, matchesDefault: false });
    expect(result).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      pickerOwnsModeShortcut: false,
    });
  });
});

it("overflows the profile picker before the permissions chip", () => {
  const result = resolveComposerControlsOwnership({
    ...base,
    matchesDefault: false,
    hasProfile: true,
    measuredHiddenBlockCount: 1,
  });
  expect(result.hiddenBlockIds).toEqual(["profile"]);
  expect(result.profileHidden).toBe(true);
  expect(result.overflowShowsPermissions).toBe(false);
  expect(result.pickerOwnsModeShortcut).toBe(false);
});
