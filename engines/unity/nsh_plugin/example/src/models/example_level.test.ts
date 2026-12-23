import { expect, test } from "nsh/test";
import {
  LEVEL_8BIT_ADVENTURER,
  LEVEL_OFFSET_GUIDE,
  PLAYABLE_LEVELS,
  buildLaunchPayload,
  defaultDifficulty,
  levelBackgroundSrc,
  loadGlobalCalibrationGuide,
} from "./example_level";
import { initialSettings, toV2SettingsPayload } from "./example_settings";

test("the playable list is 8bit Adventurer and its metadata is the AAR contract", () => {
  expect(PLAYABLE_LEVELS).toEqual([LEVEL_8BIT_ADVENTURER]);
  const level = LEVEL_8BIT_ADVENTURER;
  expect(level.id).toBe("io.cytoid.8bit_adventurer");
  expect(level.title).toBe("8bit Adventurer");
  expect(level.artist).toBe("Lime");
  expect(level.charter).toBe("TAR1412 vs HUNTER");
  expect(level.version).toBe("2");
  expect(level.assetPrefix).toBe("Levels/io.cytoid.8bit_adventurer.cytoidlevel");
  // Version-scoped: a new bundle version extracts into a new directory.
  expect(level.destSubdir).toBe("levels/io.cytoid.8bit_adventurer/v2");
  expect(level.backgroundAsset).toBe("bg.jpg");
  expect(level.musicAsset).toBe("music.mp3");
  expect(level.difficulties).toEqual([
    { type: "easy", label: "Easy", level: 4, chartAsset: "ez.txt", storyboardAsset: "storyboard_ez.json" },
    { type: "hard", label: "Hard", level: 8, chartAsset: "hd.txt", storyboardAsset: "storyboard_ez.json" },
    {
      type: "extreme",
      label: "Extreme",
      level: 14,
      chartAsset: "ex.txt",
      storyboardAsset: "storyboard.json",
    },
  ]);
  expect(defaultDifficulty(level)).toEqual(level.difficulties[2]);
  expect(levelBackgroundSrc(level)).toBe("asset:/levels/io.cytoid.8bit_adventurer/bg.jpg");
});

test("the offset guide is the hidden global-calibration level", () => {
  expect(LEVEL_OFFSET_GUIDE.id).toBe("teages.offset_guide");
  expect(LEVEL_OFFSET_GUIDE.assetPrefix).toBe("levels/offset_guide");
  expect(LEVEL_OFFSET_GUIDE.destSubdir).toBe("levels/offset_guide/v3");
  expect(LEVEL_OFFSET_GUIDE.difficulties).toEqual([
    { type: "extreme", label: "Offset test", level: 0, chartAsset: "Chart.txt" },
  ]);
  expect(levelBackgroundSrc(LEVEL_OFFSET_GUIDE)).toBe(
    "asset:/levels/offset_guide/background.png",
  );
  expect(loadGlobalCalibrationGuide()).toBe(LEVEL_OFFSET_GUIDE);
});

test("buildLaunchPayload builds a complete ranked v2 session.start payload", () => {
  const settings = initialSettings();
  const payload = buildLaunchPayload(
    LEVEL_8BIT_ADVENTURER,
    LEVEL_8BIT_ADVENTURER.difficulties[1],
    settings,
    "file:///tmp/vfs/",
    { mods: { gameMode: "standard", enabledMods: ["fast"] } },
  );
  expect(payload.mode).toBe("ranked");
  expect(payload.mods).toEqual(["fast"]);
  expect(payload.options).toEqual({ recordPlayEvents: true });
  expect(payload.tier).toBeUndefined();
  expect(payload.level.selectedDifficulty).toBe("hard");
  expect(payload.level.meta.schema_version).toBe(2);
  expect(payload.level.meta.version).toBe(2);
  expect(payload.level.meta.id).toBe("io.cytoid.8bit_adventurer");
  expect(payload.level.meta.title).toBe("8bit Adventurer");
  expect(payload.level.meta.artist).toBe("Lime");
  expect(payload.level.meta.charter).toBe("TAR1412 vs HUNTER");
  expect(payload.level.meta.music).toEqual({ path: "music.mp3" });
  expect(payload.level.meta.background).toEqual({ path: "bg.jpg" });
  // Optional level.json metadata is forwarded when the level ships it.
  expect(payload.level.meta).toMatchObject({
    artist_source: "https://soundcloud.com/kanki2/8bit-adventurer",
    illustrator: "Frantzz",
    illustrator_source: "https://twitter.com/Iriss_frantzz",
    storyboarder: "TAR1412",
    music_preview: { path: "preview.mp3" },
  });
  // `storyboard.localizations` is required (v2 § StoryboardSection): empty when none.
  expect(payload.level.meta.charts.length).toBe(3);
  expect(payload.level.meta.charts).toEqual([
    {
      type: "easy",
      difficulty: 4,
      path: "ez.txt",
      storyboard: { path: "storyboard_ez.json", localizations: {} },
    },
    {
      type: "hard",
      difficulty: 8,
      path: "hd.txt",
      storyboard: { path: "storyboard_ez.json", localizations: {} },
    },
    {
      type: "extreme",
      difficulty: 14,
      path: "ex.txt",
      storyboard: { path: "storyboard.json", localizations: {} },
    },
  ]);
  expect(payload.level.assets).toEqual({
    vfsUri: "file:///tmp/vfs/",
    chartPath: "hd.txt",
    musicPath: "music.mp3",
    storyboardPath: "storyboard_ez.json",
  });
  expect(payload.settings).toEqual(toV2SettingsPayload(settings));
});

test("game modes map to the v2 session modes and absent mods default to ranked", () => {
  const settings = initialSettings();
  const hard = LEVEL_8BIT_ADVENTURER.difficulties[1];

  const practice = buildLaunchPayload(LEVEL_8BIT_ADVENTURER, hard, settings, "file:///tmp/vfs/", {
    mods: { gameMode: "practice", enabledMods: ["slow"] },
  });
  expect(practice.mode).toBe("practice");
  expect(practice.mods).toEqual(["slow"]);

  const calibration = buildLaunchPayload(
    LEVEL_8BIT_ADVENTURER,
    hard,
    settings,
    "file:///tmp/vfs/",
    { mods: { gameMode: "calibration", enabledMods: [] } },
  );
  expect(calibration.mode).toBe("calibration");
  expect(calibration.mods).toEqual([]);

  const bare = buildLaunchPayload(LEVEL_8BIT_ADVENTURER, hard, settings, "file:///tmp/vfs/");
  expect(bare.mode).toBe("ranked");
  expect(bare.mods).toEqual([]);
});

test("tier launches include the tier block and defaults", () => {
  const settings = initialSettings();
  const extreme = LEVEL_8BIT_ADVENTURER.difficulties[2];
  const tier = buildLaunchPayload(LEVEL_8BIT_ADVENTURER, extreme, settings, "file:///tmp/vfs/", {
    mods: { gameMode: "tier", enabledMods: [] },
    tierPlay: {
      stageIndex: 2,
      maxHealth: 500,
      tierId: "t-1",
      stageCount: 4,
      initialHealth: 250,
      initialCombo: 7,
      introLabel: "Intro",
    },
  });
  expect(tier.mode).toBe("tier");
  expect(tier.tier).toEqual({
    tierId: "t-1",
    stageIndex: 2,
    stageCount: 4,
    maxHealth: 500,
    initialHealth: 250,
    initialCombo: 7,
    introLabel: "Intro",
  });

  const defaults = buildLaunchPayload(
    LEVEL_8BIT_ADVENTURER,
    extreme,
    settings,
    "file:///tmp/vfs/",
    {
      mods: { gameMode: "tier", enabledMods: [] },
      tierPlay: { stageIndex: 0, maxHealth: 100 },
    },
  );
  expect(defaults.tier).toEqual({
    tierId: "example-tier",
    stageIndex: 0,
    stageCount: 1,
    maxHealth: 100,
    initialHealth: 100,
    initialCombo: 0,
  });
  expect("introLabel" in defaults.tier!).toBe(false);
});

test("the offset guide payload names its chart and omits the storyboard", () => {
  const settings = initialSettings();
  const payload = buildLaunchPayload(
    LEVEL_OFFSET_GUIDE,
    LEVEL_OFFSET_GUIDE.difficulties[0],
    settings,
    "file:///tmp/vfs/",
  );
  expect(payload.level.meta.charts[0]).toEqual({
    type: "extreme",
    name: "Offset test",
    difficulty: 0,
    path: "Chart.txt",
  });
  expect("storyboard" in payload.level.meta.charts[0]).toBe(false);
  expect(payload.level.selectedDifficulty).toBe("extreme");
  expect(payload.level.assets).toEqual({
    vfsUri: "file:///tmp/vfs/",
    chartPath: "Chart.txt",
    musicPath: "music.ogg",
  });
  expect("storyboardPath" in payload.level.assets).toBe(false);
});
