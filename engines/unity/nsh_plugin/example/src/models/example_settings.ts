/**
 * The playground's settings model: every field, default, label list and the
 * v2 wire mapping of `flutter_plugin/example/lib/src/models/example_settings.dart`
 * and `screens/settings_widgets.dart`.
 *
 * Immutable: a change is `copyWith`, the owner keeps the current value in a
 * signal. `toV2SettingsPayload()` is the complete `session.start.settings`
 * snapshot (all 5 groups, every field populated, all 8 note-type keys).
 */
import { platform } from "nsh";

export type HoldHitSoundTiming = "begin" | "end" | "both";
export const HOLD_HIT_SOUND_TIMINGS: readonly HoldHitSoundTiming[] = ["begin", "end", "both"];

export type GraphicsQuality = "veryLow" | "low" | "medium" | "high" | "ultra";
export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ["veryLow", "low", "medium", "high", "ultra"];

export type HitboxTier = 0 | 1 | 2;

export interface ExampleSettings {
  readonly baseNoteOffset: number;
  readonly levelNoteOffset: number;
  readonly headsetNoteOffset: number;
  readonly judgmentOffset: number;
  readonly noteSize: number;
  readonly horizontalMargin: number;
  readonly verticalMargin: number;
  readonly restrictPlayAreaAspectRatio: boolean;
  readonly coverOpacity: number;
  readonly musicVolume: number;
  readonly soundEffectsVolume: number;
  readonly hitSound: string;
  readonly displayStoryboardEffects: boolean;
  readonly displayBoundaries: boolean;
  readonly skipMusicOnCompletion: boolean;
  readonly displayEarlyLateIndicators: boolean;
  readonly displayNoteIds: boolean;
  readonly useExperimentalNoteAr: boolean;
  readonly useExperimentalNoteAnimations: boolean;
  readonly clearEffectsSize: number;
  readonly displayProfiler: boolean;
  readonly adaptOverlayToSafeArea: boolean;

  /** Hitbox tier: 0 small, 1 medium, 2 large. */
  readonly hitboxClick: HitboxTier;
  readonly hitboxDrag: HitboxTier;
  readonly hitboxHold: HitboxTier;
  readonly hitboxFlick: HitboxTier;

  readonly ringColor: string;
  readonly clickFill: string;
  readonly clickFillAlt: string;
  readonly dragFill: string;
  readonly dragFillAlt: string;
  readonly cDragFill: string;
  readonly cDragFillAlt: string;
  readonly holdFill: string;
  readonly holdFillAlt: string;
  readonly longHoldFill: string;
  readonly longHoldFillAlt: string;
  readonly flickFill: string;
  readonly flickFillAlt: string;
  readonly useFillColorForDragChildNodes: boolean;

  readonly holdHitSoundTiming: HoldHitSoundTiming;
  readonly graphicsQuality: GraphicsQuality;
  readonly hitTapticFeedback: boolean;
  readonly useNativeAudio: boolean;
  readonly androidDspBufferSize: number;
}

export const HIT_SOUND_OPTIONS: readonly string[] = [
  "none",
  "click1",
  "click2",
  "click3",
  "shaker",
  "tambourine",
  "rim",
  "hat",
  "clap",
  "donk",
  "8bit",
  "quack",
];

export const HITBOX_SIZE_LABELS: readonly string[] = ["Small", "Medium", "Large"];

export const COLOR_PRESETS: readonly string[] = [
  "#FFFFFF",
  "#35A7FF",
  "#39E59E",
  "#FF5964",
  "#F2C85A",
  "#000000",
];

export const ANDROID_DSP_BUFFER_OPTIONS: readonly number[] = [-1, 128, 256, 512, 1024, 2048];

/** Default for `hitTapticFeedback`: on for iOS, off elsewhere (coarse motor vibration). */
export function defaultHitTapticFeedback(): boolean {
  return platform.os === "ios";
}

/** The defaults of the Flutter `ExampleSettings` constructor. */
export const DEFAULT_SETTINGS: ExampleSettings = {
  baseNoteOffset: 0,
  levelNoteOffset: 0,
  headsetNoteOffset: -0.05,
  judgmentOffset: 0,
  noteSize: 0,
  horizontalMargin: 3,
  verticalMargin: 3,
  restrictPlayAreaAspectRatio: true,
  coverOpacity: 0.15,
  musicVolume: 0.85,
  soundEffectsVolume: 1,
  hitSound: "click1",
  displayStoryboardEffects: true,
  displayBoundaries: false,
  skipMusicOnCompletion: true,
  displayEarlyLateIndicators: true,
  displayNoteIds: false,
  useExperimentalNoteAr: false,
  useExperimentalNoteAnimations: true,
  clearEffectsSize: 0,
  displayProfiler: false,
  adaptOverlayToSafeArea: true,
  hitboxClick: 2,
  hitboxDrag: 2,
  hitboxHold: 2,
  hitboxFlick: 1,
  ringColor: "#FFFFFF",
  clickFill: "#35A7FF",
  clickFillAlt: "#FF5964",
  dragFill: "#39E59E",
  dragFillAlt: "#39E59E",
  cDragFill: "#39E59E",
  cDragFillAlt: "#39E59E",
  holdFill: "#35A7FF",
  holdFillAlt: "#FF5964",
  longHoldFill: "#F2C85A",
  longHoldFillAlt: "#F2C85A",
  flickFill: "#35A7FF",
  flickFillAlt: "#FF5964",
  useFillColorForDragChildNodes: true,
  holdHitSoundTiming: "both",
  graphicsQuality: "high",
  hitTapticFeedback: true,
  useNativeAudio: false,
  androidDspBufferSize: -1,
};

/** `ExampleSettings.initial()`: the constructor defaults with the platform's haptic default. */
export function initialSettings(): ExampleSettings {
  return { ...DEFAULT_SETTINGS, hitTapticFeedback: defaultHitTapticFeedback() };
}

export type SettingsPatch = { [K in keyof ExampleSettings]?: ExampleSettings[K] } & object;

export function copySettings(settings: ExampleSettings, patch: SettingsPatch): ExampleSettings {
  return { ...settings, ...patch };
}

// ---------------------------------------------------------------------------
// Labels (settings_widgets.dart)
// ---------------------------------------------------------------------------

export function graphicsQualityLabel(quality: GraphicsQuality): string {
  switch (quality) {
    case "veryLow":
      return "Very low";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "ultra":
      return "Ultra";
  }
}

export function holdHitSoundTimingLabel(timing: HoldHitSoundTiming): string {
  switch (timing) {
    case "begin":
      return "Begin";
    case "end":
      return "End";
    case "both":
      return "Both";
  }
}

export function androidDspBufferLabel(size: number): string {
  return size < 0 ? "Default" : String(size);
}

// ---------------------------------------------------------------------------
// Offset slider range (settings_screen.dart)
// ---------------------------------------------------------------------------

/** The symmetric extent of an offset slider: at least ±0.5 s, growing in 0.1 s steps. */
export function offsetExtent(value: number): number {
  return Math.max(0.5, Math.ceil(Math.abs(value) * 10) / 10);
}

export function offsetMin(value: number): number {
  return -offsetExtent(value);
}

export function offsetMax(value: number): number {
  return offsetExtent(value);
}

export function offsetDivisions(value: number): number {
  return Math.round(offsetExtent(value) * 200);
}

// ---------------------------------------------------------------------------
// v2 wire mapping (ExampleSettings.toSettingsPayload)
// ---------------------------------------------------------------------------

/** The v2 note-type keys (v2 § NoteStyleSettings): all 8 are required in every map. */
export const NOTE_TYPE_KEYS = [
  "click",
  "hold",
  "longHold",
  "dragHead",
  "dragChild",
  "flick",
  "cDragHead",
  "cDragChild",
] as const;

export type HitboxSize = "small" | "medium" | "large";

export interface V2SettingsPayload {
  profile: {
    language: string;
    baseNoteOffset: number;
    levelNoteOffset: number;
    headsetNoteOffset: number;
    judgmentOffset: number;
    hitTapticFeedback: boolean;
    menuTapticFeedback: boolean;
  };
  runtime: { musicVolume: number; soundEffectsVolume: number };
  visual: {
    noteSize: number;
    horizontalMargin: number;
    verticalMargin: number;
    restrictPlayAreaAspectRatio: boolean;
    coverOpacity: number;
    displayStoryboardEffects: boolean;
    displayBoundaries: boolean;
    skipMusicOnCompletion: boolean;
    displayEarlyLateIndicators: boolean;
    displayNoteIds: boolean;
    useExperimentalNoteAr: boolean;
    useExperimentalNoteAnimations: boolean;
    clearEffectsSize: number;
    displayProfiler: boolean;
    adaptOverlayToSafeArea: boolean;
    graphicsQuality: GraphicsQuality;
  };
  audio: {
    hitSound: string;
    holdHitSoundTiming: HoldHitSoundTiming;
    useNativeAudio: boolean;
    androidDspBufferSize: number;
  };
  noteStyle: {
    hitboxSizes: Record<(typeof NOTE_TYPE_KEYS)[number], HitboxSize>;
    ringColors: Record<(typeof NOTE_TYPE_KEYS)[number], string>;
    fillColors: Record<(typeof NOTE_TYPE_KEYS)[number], string>;
    fillColorsAlt: Record<(typeof NOTE_TYPE_KEYS)[number], string>;
    useFillColorForDragChildNodes: boolean;
  };
}

export function hitboxSizeOf(tier: HitboxTier): HitboxSize {
  switch (tier) {
    case 0:
      return "small";
    case 1:
      return "medium";
    default:
      return "large";
  }
}

/** The complete v2 settings snapshot for `session.start.settings`. */
export function toV2SettingsPayload(s: ExampleSettings): V2SettingsPayload {
  const drag = hitboxSizeOf(s.hitboxDrag);
  const hold = hitboxSizeOf(s.hitboxHold);
  return {
    profile: {
      language: "en",
      baseNoteOffset: s.baseNoteOffset,
      levelNoteOffset: s.levelNoteOffset,
      headsetNoteOffset: s.headsetNoteOffset,
      judgmentOffset: s.judgmentOffset,
      hitTapticFeedback: s.hitTapticFeedback,
      menuTapticFeedback: s.hitTapticFeedback,
    },
    runtime: { musicVolume: s.musicVolume, soundEffectsVolume: s.soundEffectsVolume },
    visual: {
      noteSize: s.noteSize,
      horizontalMargin: s.horizontalMargin,
      verticalMargin: s.verticalMargin,
      restrictPlayAreaAspectRatio: s.restrictPlayAreaAspectRatio,
      coverOpacity: s.coverOpacity,
      displayStoryboardEffects: s.displayStoryboardEffects,
      displayBoundaries: s.displayBoundaries,
      skipMusicOnCompletion: s.skipMusicOnCompletion,
      displayEarlyLateIndicators: s.displayEarlyLateIndicators,
      displayNoteIds: s.displayNoteIds,
      useExperimentalNoteAr: s.useExperimentalNoteAr,
      useExperimentalNoteAnimations: s.useExperimentalNoteAnimations,
      clearEffectsSize: s.clearEffectsSize,
      displayProfiler: s.displayProfiler,
      adaptOverlayToSafeArea: s.adaptOverlayToSafeArea,
      graphicsQuality: s.graphicsQuality,
    },
    audio: {
      hitSound: s.hitSound,
      holdHitSoundTiming: s.holdHitSoundTiming,
      useNativeAudio: s.useNativeAudio,
      androidDspBufferSize: s.androidDspBufferSize,
    },
    noteStyle: {
      hitboxSizes: {
        click: hitboxSizeOf(s.hitboxClick),
        hold,
        longHold: hold,
        dragHead: drag,
        dragChild: drag,
        flick: hitboxSizeOf(s.hitboxFlick),
        cDragHead: drag,
        cDragChild: drag,
      },
      ringColors: {
        click: s.ringColor,
        hold: s.ringColor,
        longHold: s.ringColor,
        dragHead: s.ringColor,
        dragChild: s.ringColor,
        flick: s.ringColor,
        cDragHead: s.ringColor,
        cDragChild: s.ringColor,
      },
      fillColors: {
        click: s.clickFill,
        hold: s.holdFill,
        longHold: s.longHoldFill,
        dragHead: s.dragFill,
        dragChild: s.dragFill,
        flick: s.flickFill,
        cDragHead: s.cDragFill,
        cDragChild: s.cDragFill,
      },
      fillColorsAlt: {
        click: s.clickFillAlt,
        hold: s.holdFillAlt,
        longHold: s.longHoldFillAlt,
        dragHead: s.dragFillAlt,
        dragChild: s.dragFillAlt,
        flick: s.flickFillAlt,
        cDragHead: s.cDragFillAlt,
        cDragChild: s.cDragFillAlt,
      },
      useFillColorForDragChildNodes: s.useFillColorForDragChildNodes,
    },
  };
}

// ---------------------------------------------------------------------------
// Color helpers (settings_widgets.dart ColorHexTile)
// ---------------------------------------------------------------------------

/** `#rrggbb` of a hex color, or `null` when it does not parse. */
export function parseHexColor(hex: string): string | null {
  const normalized = hex.startsWith("#") ? hex.substring(1) : hex;
  if (normalized.length !== 6) return null;
  if (!/^[0-9A-Fa-f]{6}$/.test(normalized)) return null;
  return normalized.toUpperCase();
}

/** Normalizes user hex input (`abc`, `#abc`, `#AABBCC`) to `#RRGGBB`; `null` when invalid. */
export function normalizeHexColor(input: string): string | null {
  const parsed = parseHexColor(input.trim());
  return parsed === null ? null : "#" + parsed;
}
