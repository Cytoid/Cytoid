/**
 * The playground's mods model (ported from the former Flutter playground's `example_mods.dart`
 * plus the mutual-exclusion rules of `screens/mods_selection_screen.dart`).
 *
 * A mod's key IS its v2 wire name (lower camel, v2 § Mods); `modWireName` is
 * the PascalCase label the chips show (`FlipX`, `FC`, `AP`, `ExHard`, ...).
 */
export type GameMode = "standard" | "practice" | "calibration" | "tier" | "globalCalibration";

/** `GameMode.values`, in order. */
export const GAME_MODES: readonly GameMode[] = [
  "standard",
  "practice",
  "calibration",
  "tier",
  "globalCalibration",
];

/** The modes the Mods screen offers as chips (not `tier`, not `globalCalibration`). */
export const SELECTABLE_GAME_MODES: readonly GameMode[] = GAME_MODES.filter(
  (mode) => mode !== "globalCalibration" && mode !== "tier",
);

export function modeLabel(mode: GameMode): string {
  switch (mode) {
    case "standard":
      return "Standard";
    case "practice":
      return "Practice";
    case "calibration":
      return "Calibration";
    case "globalCalibration":
      return "Global calibration";
    case "tier":
      return "Tier";
  }
}

export type SessionMode = "ranked" | "practice" | "calibration" | "globalCalibration" | "tier";

/** `ExampleMods.toSessionMode()`: the v2 `session.start.mode` of a game mode. */
export function toSessionMode(mode: GameMode): SessionMode {
  switch (mode) {
    case "standard":
      return "ranked";
    case "practice":
      return "practice";
    case "calibration":
      return "calibration";
    case "globalCalibration":
      return "globalCalibration";
    case "tier":
      return "tier";
  }
}

export type GameMod =
  | "flipX"
  | "flipY"
  | "flipAll"
  | "slow"
  | "fast"
  | "fc"
  | "ap"
  | "hard"
  | "exHard"
  | "hideScanline"
  | "hideNotes"
  | "autoDrag"
  | "autoHold"
  | "autoFlick"
  | "auto";

/** `GameMod.values`, in order: the chip order of the Mods screen. */
export const GAME_MODS: readonly GameMod[] = [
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
];

/** The PascalCase chip label (`GameMod.wireName`). */
export function modWireName(mod: GameMod): string {
  switch (mod) {
    case "flipX":
      return "FlipX";
    case "flipY":
      return "FlipY";
    case "flipAll":
      return "FlipAll";
    case "slow":
      return "Slow";
    case "fast":
      return "Fast";
    case "fc":
      return "FC";
    case "ap":
      return "AP";
    case "hard":
      return "Hard";
    case "exHard":
      return "ExHard";
    case "hideScanline":
      return "HideScanline";
    case "hideNotes":
      return "HideNotes";
    case "autoDrag":
      return "AutoDrag";
    case "autoHold":
      return "AutoHold";
    case "autoFlick":
      return "AutoFlick";
    case "auto":
      return "Auto";
  }
}

/** The Tier screen's mod chips (`tier_stage_debug_screen.dart`). */
export const TIER_MODS: readonly GameMod[] = ["fast", "slow", "hideScanline", "hideNotes"];

export interface ExampleMods {
  readonly gameMode: GameMode;
  /** In `GAME_MODS` order, unique. */
  readonly enabledMods: readonly GameMod[];
}

export const NO_MODS: ExampleMods = { gameMode: "standard", enabledMods: [] };

export function copyMods(
  mods: ExampleMods,
  patch: { gameMode?: GameMode; enabledMods?: readonly GameMod[] },
): ExampleMods {
  return {
    gameMode: patch.gameMode ?? mods.gameMode,
    enabledMods: patch.enabledMods ?? mods.enabledMods,
  };
}

const AUTO_FAMILY: readonly GameMod[] = ["auto", "autoDrag", "autoHold", "autoFlick"];

/** The mods that selecting `mod` switches off (`_handleModToggle`). */
export function exclusionsOf(mod: GameMod): readonly GameMod[] {
  switch (mod) {
    case "fast":
      return ["slow"];
    case "slow":
      return ["fast"];
    case "flipAll":
      return ["flipX", "flipY"];
    case "flipX":
    case "flipY":
      return ["flipAll"];
    case "exHard":
      return ["hard"];
    case "hard":
      return ["exHard"];
    case "auto":
    case "autoDrag":
    case "autoHold":
    case "autoFlick":
      return ["ap", "fc"];
    case "ap":
    case "fc":
      return AUTO_FAMILY;
    case "hideScanline":
    case "hideNotes":
      return [];
  }
}

function inModOrder(mods: Iterable<GameMod>): GameMod[] {
  const set = new Set(mods);
  return GAME_MODS.filter((mod) => set.has(mod));
}

/**
 * `ModsSelectionScreen._handleModToggle`: selecting a mod adds it and removes
 * its exclusions (`Fast`↔`Slow`, `FlipAll`↔`FlipX`/`FlipY`, `Hard`↔`ExHard`,
 * the Auto family↔`AP`/`FC`; `AP` and `FC` do NOT exclude each other);
 * deselecting only removes it.
 */
export function toggleMod(mods: ExampleMods, mod: GameMod, selected: boolean): ExampleMods {
  const current = new Set(mods.enabledMods);
  if (selected) {
    current.add(mod);
    for (const excluded of exclusionsOf(mod)) current.delete(excluded);
  } else {
    current.delete(mod);
  }
  return copyMods(mods, { enabledMods: inModOrder(current) });
}

/** `ExampleMods.toModStringList()`: the v2 `session.start.mods` array. */
export function toModWireList(enabledMods: readonly GameMod[]): string[] {
  return inModOrder(enabledMods);
}

/** Whether an enabled set has an auto-class mod (v2 § Auto-class Recording Rule). */
export function usesAutoMod(enabledMods: readonly GameMod[]): boolean {
  return enabledMods.some((mod) => AUTO_FAMILY.includes(mod));
}
