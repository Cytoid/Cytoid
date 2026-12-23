/**
 * The playground's bundled levels and the v2 `session.start` builder
 * (ported from the former Flutter playground's `example_level.dart`).
 *
 * `assetPrefix` is kept from the nsh playground's `protocol.ts`: on Android
 * `UnityEngine.materializeAssetDir` unzips `Levels/io.cytoid.8bit_adventurer.cytoidlevel`
 * out of `cytoid-unity-core.aar`, so that string is a contract with the AAR
 * and must not change. `destSubdir` is only the host's extraction directory
 * (`<cache>/cytoid/<destSubdir>`); it is derived from the level's id and
 * version, because the extraction is marked done with a sentinel file and
 * never redone — an updated bundle must not be served from the old copy.
 */
import { UnityEngine } from "cytoid-unity-engine";
import { toModWireList, toSessionMode, type ExampleMods } from "./example_mods";
import { toV2SettingsPayload, type ExampleSettings } from "./example_settings";
import type { ChartSection, LevelMetaPayload, SessionStartPayload } from "../protocol";

/** Folder name under the level asset root reserved for global calibration (not listed). */
export const HIDDEN_LEVEL_FOLDER_NAME = "offset_guide";

/** Root path of the bundled level assets. */
export const LEVEL_ASSET_ROOT = "assets/levels";

export interface ExampleDifficulty {
  readonly type: string;
  readonly label: string;
  readonly level: number;
  readonly chartAsset: string;
  readonly storyboardAsset?: string;
  /** BCP-47 locale → VFS-relative localization path (v2 § StoryboardSection). */
  readonly storyboardLocalizations?: Readonly<Record<string, string>>;
}

export interface ExampleLevel {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly artist: string;
  readonly charter: string;
  /** Optional `level.json` metadata, forwarded when the level ships it. */
  readonly artistSource?: string;
  readonly illustrator?: string;
  readonly illustratorSource?: string;
  readonly storyboarder?: string;
  /** `music_preview.path`. */
  readonly musicPreview?: string;
  readonly baseAssetPath: string;
  readonly backgroundAsset: string;
  readonly musicAsset: string;
  readonly difficulties: readonly ExampleDifficulty[];
  /** The directory the host copies into the VFS (Android: an AAR entry). */
  readonly assetPrefix: string;
  /** The VFS sub-directory `materializeAssetDir` extracts into: the level's directory, scoped by `/v<version>`. */
  readonly destSubdir: string;
}

/**
 * A bundled level with its `destSubdir` derived: `<subdir>/v<version>`, so a new
 * version of the bundle extracts into a new directory instead of reusing the
 * sentinel-marked copy of the old one. `subdir` is the un-versioned directory
 * the level always extracted into.
 */
function bundledLevel(level: Omit<ExampleLevel, "destSubdir">, subdir: string): ExampleLevel {
  return { ...level, destSubdir: `${subdir}/v${level.version}` };
}

export function defaultDifficulty(level: ExampleLevel): ExampleDifficulty {
  return level.difficulties[level.difficulties.length - 1];
}

export function levelMetaAsset(level: ExampleLevel): string {
  return level.baseAssetPath + "/level.json";
}

/** The `asset:/` URL of the level's background for `Image.src`. */
export function levelBackgroundSrc(level: ExampleLevel): string {
  return "asset:/" + level.baseAssetPath.replace(/^assets\//, "") + "/" + level.backgroundAsset;
}

function difficultyLabel(type: string): string {
  switch (type) {
    case "easy":
      return "Easy";
    case "hard":
      return "Hard";
    case "extreme":
      return "Extreme";
    default:
      return type;
  }
}

/** Bundled sample level: 8bit Adventurer (io.cytoid.8bit_adventurer). */
export const LEVEL_8BIT_ADVENTURER: ExampleLevel = bundledLevel({
  id: "io.cytoid.8bit_adventurer",
  version: "2",
  title: "8bit Adventurer",
  artist: "Lime",
  artistSource: "https://soundcloud.com/kanki2/8bit-adventurer",
  illustrator: "Frantzz",
  illustratorSource: "https://twitter.com/Iriss_frantzz",
  charter: "TAR1412 vs HUNTER",
  storyboarder: "TAR1412",
  musicPreview: "preview.mp3",
  baseAssetPath: LEVEL_ASSET_ROOT + "/io.cytoid.8bit_adventurer",
  backgroundAsset: "bg.jpg",
  musicAsset: "music.mp3",
  difficulties: [
    { type: "easy", label: "Easy", level: 4, chartAsset: "ez.txt", storyboardAsset: "storyboard_ez.json" },
    { type: "hard", label: "Hard", level: 8, chartAsset: "hd.txt", storyboardAsset: "storyboard_ez.json" },
    { type: "extreme", label: "Extreme", level: 14, chartAsset: "ex.txt", storyboardAsset: "storyboard.json" },
  ],
  assetPrefix: "Levels/io.cytoid.8bit_adventurer.cytoidlevel",
}, "levels/io.cytoid.8bit_adventurer");

/** Bundled sample level: Offset Setting Guide (teages.offset_guide), hidden from the song list. */
export const LEVEL_OFFSET_GUIDE: ExampleLevel = bundledLevel({
  id: "teages.offset_guide",
  version: "3",
  title: "Offset Setting Guide",
  artist: "Teages",
  illustrator: "Teages",
  charter: "Teages",
  musicPreview: "preview.ogg",
  baseAssetPath: LEVEL_ASSET_ROOT + "/" + HIDDEN_LEVEL_FOLDER_NAME,
  backgroundAsset: "background.png",
  musicAsset: "music.ogg",
  difficulties: [{ type: "extreme", label: "Offset test", level: 0, chartAsset: "Chart.txt" }],
  assetPrefix: "levels/offset_guide",
}, "levels/offset_guide");

/** The playable song list (`ExampleLevelRepository.loadLevels`): every level folder except the hidden guide, by title. */
export const PLAYABLE_LEVELS: readonly ExampleLevel[] = [LEVEL_8BIT_ADVENTURER].slice().sort((a, b) =>
  a.title < b.title ? -1 : a.title > b.title ? 1 : 0,
);

/** The global-calibration guide (`loadGlobalCalibrationGuide`). */
export function loadGlobalCalibrationGuide(): ExampleLevel {
  return LEVEL_OFFSET_GUIDE;
}

// ---------------------------------------------------------------------------
// Tier launch (tier_play_launch.dart → TierLaunchPayload)
// ---------------------------------------------------------------------------

export interface TierPlayLaunch {
  readonly tierId?: string;
  readonly stageIndex: number;
  readonly stageCount?: number;
  readonly maxHealth: number;
  readonly initialHealth?: number;
  readonly initialCombo?: number;
  readonly introLabel?: string;
}

/** `createLaunchPayload`'s tier block: every optional input defaults (`example-tier`, 1 stage, full health, 0 combo). */
export type TierLaunchPayload = {
  tierId: string;
  stageIndex: number;
  stageCount: number;
  maxHealth: number;
  initialHealth: number;
  initialCombo: number;
  introLabel?: string;
};

/** `createLaunchPayload`'s tier block: every optional input defaults (`example-tier`, 1 stage, full health, 0 combo). */
export function toTierLaunchPayload(tier: TierPlayLaunch): TierLaunchPayload {
  const out: TierLaunchPayload = {
    tierId: tier.tierId ?? "example-tier",
    stageIndex: tier.stageIndex,
    stageCount: tier.stageCount ?? 1,
    maxHealth: tier.maxHealth,
    initialHealth: tier.initialHealth ?? tier.maxHealth,
    initialCombo: tier.initialCombo ?? 0,
  };
  if (tier.introLabel !== undefined) out.introLabel = tier.introLabel;
  return out;
}

// ---------------------------------------------------------------------------
// session.start
// ---------------------------------------------------------------------------

export interface LaunchPayloadOptions {
  /** Absent for the Tier screen (mode `tier`) and the global calibration (its own mods). */
  mods?: ExampleMods;
  tierPlay?: TierPlayLaunch;
}

/** How a level's bundled directory becomes a VFS root URI (sync today; may be a promise, e.g. under a test stand-in). */
export interface LevelVfsMaterializer {
  materialize(level: ExampleLevel): string | Promise<string>;
}

/** The real VFS materializer: copies the bundled directory and returns its `file://` root URI. */
export const defaultVfsMaterializer: LevelVfsMaterializer = {
  materialize(level) {
    return UnityEngine.materializeAssetDir(level.assetPrefix, level.destSubdir);
  },
};

/** `ExampleLevel.createLaunchPayload`: a complete v2 `session.start` payload for one difficulty. */
export function buildLaunchPayload(
  level: ExampleLevel,
  difficulty: ExampleDifficulty,
  settings: ExampleSettings,
  vfsUri: string,
  options: LaunchPayloadOptions = {},
): SessionStartPayload {
  const assets: SessionStartPayload["level"]["assets"] = {
    vfsUri,
    chartPath: difficulty.chartAsset,
    musicPath: level.musicAsset,
  };
  if (difficulty.storyboardAsset) assets.storyboardPath = difficulty.storyboardAsset;

  const meta: LevelMetaPayload = {
    schema_version: 2,
    version: Number(level.version),
    id: level.id,
    title: level.title,
    artist: level.artist,
    // Optional level.json metadata, forwarded when the level ships it.
    ...(level.artistSource !== undefined ? { artist_source: level.artistSource } : {}),
    ...(level.illustrator !== undefined ? { illustrator: level.illustrator } : {}),
    ...(level.illustratorSource !== undefined ? { illustrator_source: level.illustratorSource } : {}),
    charter: level.charter,
    ...(level.storyboarder !== undefined ? { storyboarder: level.storyboarder } : {}),
    music: { path: level.musicAsset },
    ...(level.musicPreview !== undefined ? { music_preview: { path: level.musicPreview } } : {}),
    background: { path: level.backgroundAsset },
    charts: level.difficulties.map((d) => {
      const chart: ChartSection = { type: d.type, difficulty: d.level, path: d.chartAsset };
      if (d.label !== difficultyLabel(d.type)) chart.name = d.label;
      if (d.storyboardAsset) {
        // `localizations` is required (v2 § StoryboardSection): an empty object when none.
        chart.storyboard = { path: d.storyboardAsset, localizations: d.storyboardLocalizations ?? {} };
      }
      return chart;
    }),
  };

  const payload: SessionStartPayload = {
    mode: options.tierPlay ? "tier" : options.mods ? toSessionMode(options.mods.gameMode) : "ranked",
    level: {
      meta,
      selectedDifficulty: difficulty.type,
      assets,
    },
    mods: options.mods ? toModWireList(options.mods.enabledMods) : [],
    settings: toV2SettingsPayload(settings),
    options: { recordPlayEvents: true },
  };
  if (options.tierPlay) payload.tier = toTierLaunchPayload(options.tierPlay);
  return payload;
}
