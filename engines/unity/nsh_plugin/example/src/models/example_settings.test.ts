import { expect, test } from "nsh/test";
import {
  ANDROID_DSP_BUFFER_OPTIONS,
  COLOR_PRESETS,
  DEFAULT_SETTINGS,
  GRAPHICS_QUALITIES,
  HITBOX_SIZE_LABELS,
  HIT_SOUND_OPTIONS,
  HOLD_HIT_SOUND_TIMINGS,
  NOTE_TYPE_KEYS,
  androidDspBufferLabel,
  copySettings,
  defaultHitTapticFeedback,
  graphicsQualityLabel,
  holdHitSoundTimingLabel,
  initialSettings,
  normalizeHexColor,
  offsetDivisions,
  offsetExtent,
  offsetMax,
  offsetMin,
  parseHexColor,
  toV2SettingsPayload,
} from "./example_settings";

test("initialSettings is DEFAULT_SETTINGS with the platform haptic default", () => {
  expect(initialSettings()).toEqual({
    ...DEFAULT_SETTINGS,
    hitTapticFeedback: defaultHitTapticFeedback(),
  });
  expect(defaultHitTapticFeedback()).toBe(true);
});

test("the default settings match the Flutter constructor", () => {
  const s = initialSettings();
  expect(s.musicVolume).toBe(0.85);
  expect(s.soundEffectsVolume).toBe(1);
  expect(s.hitSound).toBe("click1");
  expect(s.headsetNoteOffset).toBe(-0.05);
  expect(s.horizontalMargin).toBe(3);
  expect(s.verticalMargin).toBe(3);
  expect(s.coverOpacity).toBe(0.15);
  expect(s.skipMusicOnCompletion).toBe(true);
  expect(s.displayEarlyLateIndicators).toBe(true);
  expect(s.useExperimentalNoteAnimations).toBe(true);
  expect(s.clearEffectsSize).toBe(0);
  expect(s.hitboxClick).toBe(2);
  expect(s.hitboxDrag).toBe(2);
  expect(s.hitboxHold).toBe(2);
  expect(s.hitboxFlick).toBe(1);
  expect(s.ringColor).toBe("#FFFFFF");
  expect(s.clickFill).toBe("#35A7FF");
  expect(s.clickFillAlt).toBe("#FF5964");
  expect(s.dragFill).toBe("#39E59E");
  expect(s.cDragFillAlt).toBe("#39E59E");
  expect(s.holdFillAlt).toBe("#FF5964");
  expect(s.longHoldFill).toBe("#F2C85A");
  expect(s.flickFillAlt).toBe("#FF5964");
  expect(s.useFillColorForDragChildNodes).toBe(true);
  expect(s.holdHitSoundTiming).toBe("both");
  expect(s.graphicsQuality).toBe("high");
  expect(s.useNativeAudio).toBe(false);
  expect(s.androidDspBufferSize).toBe(-1);
  expect(s.baseNoteOffset).toBe(0);
  expect(s.levelNoteOffset).toBe(0);
  expect(s.judgmentOffset).toBe(0);
  expect(s.noteSize).toBe(0);
});

test("the option lists and labels are the Flutter sets, in order", () => {
  expect(HIT_SOUND_OPTIONS).toEqual([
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
  ]);
  expect(HIT_SOUND_OPTIONS.length).toBe(12);
  expect(HITBOX_SIZE_LABELS).toEqual(["Small", "Medium", "Large"]);
  expect(COLOR_PRESETS).toEqual([
    "#FFFFFF",
    "#35A7FF",
    "#39E59E",
    "#FF5964",
    "#F2C85A",
    "#000000",
  ]);
  expect(COLOR_PRESETS.length).toBe(6);
  expect(ANDROID_DSP_BUFFER_OPTIONS).toEqual([-1, 128, 256, 512, 1024, 2048]);
  expect(GRAPHICS_QUALITIES).toEqual(["veryLow", "low", "medium", "high", "ultra"]);
  expect(HOLD_HIT_SOUND_TIMINGS).toEqual(["begin", "end", "both"]);

  expect(graphicsQualityLabel("veryLow")).toBe("Very low");
  expect(graphicsQualityLabel("low")).toBe("Low");
  expect(graphicsQualityLabel("medium")).toBe("Medium");
  expect(graphicsQualityLabel("high")).toBe("High");
  expect(graphicsQualityLabel("ultra")).toBe("Ultra");

  expect(holdHitSoundTimingLabel("begin")).toBe("Begin");
  expect(holdHitSoundTimingLabel("end")).toBe("End");
  expect(holdHitSoundTimingLabel("both")).toBe("Both");

  expect(androidDspBufferLabel(-1)).toBe("Default");
  expect(androidDspBufferLabel(512)).toBe("512");
});

test("offset slider ranges grow in 0.1 s steps beyond the ±0.5 s floor", () => {
  expect(offsetExtent(0)).toBe(0.5);
  expect(offsetMin(0)).toBe(-0.5);
  // The ±0.5 s floor wins while the value is within it; beyond it the extent grows.
  expect(offsetMax(0.35)).toBe(0.5);
  expect(offsetDivisions(0)).toBe(100);
  expect(offsetExtent(0.51)).toBe(0.6);
  expect(offsetMax(0.51)).toBe(0.6);
  expect(offsetMin(-0.05)).toBe(-0.5);
});

test("copySettings patches only the given fields", () => {
  const base = initialSettings();
  const patched = copySettings(base, { musicVolume: 0.25, displayNoteIds: true });
  expect(patched).toEqual({ ...base, musicVolume: 0.25, displayNoteIds: true });
  expect(base).toEqual(initialSettings());
  expect(patched.hitSound).toBe(base.hitSound);
  expect(patched.graphicsQuality).toBe(base.graphicsQuality);
});

test("toV2SettingsPayload is the complete v2 settings snapshot", () => {
  const s = initialSettings();
  const payload = toV2SettingsPayload(s);
  expect(payload).toEqual({
    profile: {
      language: "en",
      baseNoteOffset: 0,
      levelNoteOffset: 0,
      headsetNoteOffset: -0.05,
      judgmentOffset: 0,
      hitTapticFeedback: true,
      menuTapticFeedback: true,
    },
    runtime: { musicVolume: 0.85, soundEffectsVolume: 1 },
    visual: {
      noteSize: 0,
      horizontalMargin: 3,
      verticalMargin: 3,
      restrictPlayAreaAspectRatio: true,
      coverOpacity: 0.15,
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
      graphicsQuality: "high",
    },
    audio: {
      hitSound: "click1",
      holdHitSoundTiming: "both",
      useNativeAudio: false,
      androidDspBufferSize: -1,
    },
    noteStyle: {
      hitboxSizes: {
        click: "large",
        hold: "large",
        longHold: "large",
        dragHead: "large",
        dragChild: "large",
        flick: "medium",
        cDragHead: "large",
        cDragChild: "large",
      },
      ringColors: {
        click: "#FFFFFF",
        hold: "#FFFFFF",
        longHold: "#FFFFFF",
        dragHead: "#FFFFFF",
        dragChild: "#FFFFFF",
        flick: "#FFFFFF",
        cDragHead: "#FFFFFF",
        cDragChild: "#FFFFFF",
      },
      fillColors: {
        click: "#35A7FF",
        hold: "#35A7FF",
        longHold: "#F2C85A",
        dragHead: "#39E59E",
        dragChild: "#39E59E",
        flick: "#35A7FF",
        cDragHead: "#39E59E",
        cDragChild: "#39E59E",
      },
      fillColorsAlt: {
        click: "#FF5964",
        hold: "#FF5964",
        longHold: "#F2C85A",
        dragHead: "#39E59E",
        dragChild: "#39E59E",
        flick: "#FF5964",
        cDragHead: "#39E59E",
        cDragChild: "#39E59E",
      },
      useFillColorForDragChildNodes: true,
    },
  });

  const keys = [...NOTE_TYPE_KEYS];
  expect(keys.length).toBe(8);
  for (const map of [
    payload.noteStyle.hitboxSizes,
    payload.noteStyle.ringColors,
    payload.noteStyle.fillColors,
    payload.noteStyle.fillColorsAlt,
  ]) {
    expect(Object.keys(map).length).toBe(8);
    expect(Object.keys(map)).toEqual(keys);
  }
});

test("toV2SettingsPayload maps the hitbox tiers, colors and toggles", () => {
  const s = copySettings(initialSettings(), {
    hitboxDrag: 0,
    hitboxHold: 1,
    hitboxFlick: 0,
    graphicsQuality: "ultra",
    holdHitSoundTiming: "begin",
    ringColor: "#123456",
    hitTapticFeedback: false,
  });
  const payload = toV2SettingsPayload(s);
  expect(payload.noteStyle.hitboxSizes).toEqual({
    click: "large",
    hold: "medium",
    longHold: "medium",
    dragHead: "small",
    dragChild: "small",
    flick: "small",
    cDragHead: "small",
    cDragChild: "small",
  });
  expect(payload.visual.graphicsQuality).toBe("ultra");
  expect(payload.audio.holdHitSoundTiming).toBe("begin");
  for (const value of Object.values(payload.noteStyle.ringColors)) {
    expect(value).toBe("#123456");
  }
  expect(payload.profile.hitTapticFeedback).toBe(false);
  expect(payload.profile.menuTapticFeedback).toBe(false);
});

test("parseHexColor and normalizeHexColor accept only six hex digits", () => {
  expect(parseHexColor("#AABBCC")).toBe("AABBCC");
  expect(parseHexColor("aabbcc")).toBe("AABBCC");
  expect(parseHexColor("#FFF")).toBeNull();
  expect(parseHexColor("#GGGGGG")).toBeNull();

  expect(normalizeHexColor(" abc ")).toBeNull();
  expect(normalizeHexColor("a1b2c3")).toBe("#A1B2C3");
  expect(normalizeHexColor("#a1B2C3")).toBe("#A1B2C3");
  expect(normalizeHexColor("xyz")).toBeNull();
});
