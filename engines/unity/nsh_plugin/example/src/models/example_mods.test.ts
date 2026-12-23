import { expect, test } from "nsh/test";
import {
  exclusionsOf,
  GAME_MODS,
  NO_MODS,
  SELECTABLE_GAME_MODES,
  toModWireList,
  toSessionMode,
  toggleMod,
  usesAutoMod,
} from "./example_mods";

test("the 15 mods and 3 selectable modes are the Flutter sets, in order", () => {
  expect(GAME_MODS).toEqual([
    "flipX",
    "flipY",
    "flipAll",
    "slow",
    "fast",
    "fc",
    "ap",
    "hard",
    "exHard",
    "hideScanline",
    "hideNotes",
    "autoDrag",
    "autoHold",
    "autoFlick",
    "auto",
  ]);
  expect(SELECTABLE_GAME_MODES).toEqual(["standard", "practice", "calibration"]);
  expect(toSessionMode("standard")).toBe("ranked");
  expect(toSessionMode("practice")).toBe("practice");
  expect(toSessionMode("calibration")).toBe("calibration");
  expect(toSessionMode("globalCalibration")).toBe("globalCalibration");
  expect(toSessionMode("tier")).toBe("tier");
});

test("Fast and Slow exclude each other", () => {
  let mods = toggleMod(NO_MODS, "fast", true);
  expect(mods.enabledMods).toEqual(["fast"]);
  mods = toggleMod(mods, "slow", true);
  expect(mods.enabledMods).toEqual(["slow"]);
  mods = toggleMod(mods, "fast", true);
  expect(mods.enabledMods).toEqual(["fast"]);
  expect(exclusionsOf("fast")).toEqual(["slow"]);
  expect(exclusionsOf("slow")).toEqual(["fast"]);
});

test("FlipAll excludes FlipX and FlipY, and they exclude it", () => {
  let mods = toggleMod(toggleMod(NO_MODS, "flipX", true), "flipY", true);
  expect(mods.enabledMods).toEqual(["flipX", "flipY"]);
  mods = toggleMod(mods, "flipAll", true);
  expect(mods.enabledMods).toEqual(["flipAll"]);
  mods = toggleMod(mods, "flipX", true);
  expect(mods.enabledMods).toEqual(["flipX"]);
});

test("Hard and ExHard exclude each other", () => {
  let mods = toggleMod(NO_MODS, "hard", true);
  mods = toggleMod(mods, "exHard", true);
  expect(mods.enabledMods).toEqual(["exHard"]);
  mods = toggleMod(mods, "hard", true);
  expect(mods.enabledMods).toEqual(["hard"]);
});

test("the Auto family excludes AP and FC, but AP and FC do not exclude each other", () => {
  let mods = toggleMod(toggleMod(NO_MODS, "ap", true), "fc", true);
  expect(mods.enabledMods).toEqual(["fc", "ap"]);
  for (const auto of ["auto", "autoDrag", "autoHold", "autoFlick"] as const) {
    const withAuto = toggleMod(mods, auto, true);
    expect(withAuto.enabledMods).toEqual([auto]);
  }
  mods = toggleMod(toggleMod(NO_MODS, "auto", true), "ap", true);
  expect(mods.enabledMods).toEqual(["ap"]);
  mods = toggleMod(toggleMod(NO_MODS, "autoFlick", true), "fc", true);
  expect(mods.enabledMods).toEqual(["fc"]);
});

test("HideScanline and HideNotes exclude nothing; deselecting only removes the mod", () => {
  expect(exclusionsOf("hideScanline")).toEqual([]);
  expect(exclusionsOf("hideNotes")).toEqual([]);
  let mods = toggleMod(toggleMod(NO_MODS, "hideScanline", true), "hideNotes", true);
  expect(mods.enabledMods).toEqual(["hideScanline", "hideNotes"]);
  mods = toggleMod(mods, "hideScanline", false);
  expect(mods.enabledMods).toEqual(["hideNotes"]);
});

test("the wire list is the v2 lower-camel ids in chip order, whatever the toggle order", () => {
  let mods = toggleMod(toggleMod(toggleMod(NO_MODS, "auto", true), "slow", true), "flipY", true);
  expect(mods.enabledMods).toEqual(["flipY", "slow", "auto"]);
  expect(toModWireList(mods.enabledMods)).toEqual(["flipY", "slow", "auto"]);
  expect(usesAutoMod(mods.enabledMods)).toBe(true);
  expect(usesAutoMod(["flipY"])).toBe(false);
  expect(toModWireList([])).toEqual([]);
});
