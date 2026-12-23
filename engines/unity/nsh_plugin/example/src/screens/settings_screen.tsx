/**
 * `screens/settings_screen.dart`: the four settings tabs (General, Gameplay,
 * Visual, Advanced) over the single reactive `AppState`.
 */
import type { AppState } from "../app_state";
import { Scroll, View, platform, signal } from "nsh";
import { Button, ExposedDropdown, Tabs } from "nsh-material";
import { ICONS } from "../icons";
import { BridgeOnlyHeader, ScreenTitle } from "../widgets/headers";
import {
  HIT_SOUND_OPTIONS,
  androidDspBufferLabel,
  graphicsQualityLabel,
  holdHitSoundTimingLabel,
  offsetDivisions,
  offsetMax,
  offsetMin,
  type GraphicsQuality,
  type HoldHitSoundTiming,
} from "../models/example_settings";
import { defaultDifficulty, loadGlobalCalibrationGuide } from "../models/example_level";
import {
  ColorHexTile,
  EnumDropdownTile,
  HitboxSizeTile,
  SliderTile,
  SwitchListTile,
} from "./settings_widgets";

const TABS = [
  { id: "general", label: "General" },
  { id: "gameplay", label: "Gameplay" },
  { id: "visual", label: "Visual" },
  { id: "advanced", label: "Advanced" },
];

const HOLD_HIT_SOUND_TIMING_LABELS = ["Begin", "End", "Both"];
const HOLD_HIT_SOUND_TIMING_BY_LABEL: Record<string, HoldHitSoundTiming> = {
  Begin: "begin",
  End: "end",
  Both: "both",
};

const GRAPHICS_QUALITY_LABELS = ["Very low", "Low", "Medium", "High", "Ultra"];
const GRAPHICS_QUALITY_BY_LABEL: Record<string, GraphicsQuality> = {
  "Very low": "veryLow",
  Low: "low",
  Medium: "medium",
  High: "high",
  Ultra: "ultra",
};

const DSP_BUFFER_LABELS = ["Default", "128", "256", "512", "1024", "2048"];
const DSP_BUFFER_BY_LABEL: Record<string, number> = {
  Default: -1,
  "128": 128,
  "256": 256,
  "512": 512,
  "1024": 1024,
  "2048": 2048,
};

function startGlobalCalibration(app: AppState): void {
  const level = loadGlobalCalibrationGuide();
  void app.pushGame({
    level,
    difficulty: defaultDifficulty(level),
    options: { mods: { gameMode: "globalCalibration", enabledMods: [] } },
    onCalibrationResult: (result) => app.handleCalibrationResult(result),
  });
}

export function SettingsScreen(props: { app: AppState }) {
  const app = props.app;
  const tab = signal("general");
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: 24, paddingLeft: 16, paddingRight: 16 }}>
        <ScreenTitle testID="settings-title">Settings</ScreenTitle>
      </View>
      <Tabs
        testID="settings-tab"
        items={TABS}
        value={tab()}
        onChange={(id) => tab.set(id)}
        scrollable
        align="start"
      />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{ paddingTop: 16, paddingBottom: 24, paddingLeft: 16, paddingRight: 16 }}
      >
        <If when={tab() === "general"}>
          <GeneralTab app={app} />
        </If>
        <If when={tab() === "gameplay"}>
          <GameplayTab app={app} />
        </If>
        <If when={tab() === "visual"}>
          <VisualTab app={app} />
        </If>
        <If when={tab() === "advanced"}>
          <AdvancedTab app={app} />
        </If>
      </Scroll>
    </View>
  );
}

function GeneralTab(props: { app: AppState }) {
  const app = props.app;
  return (
    <>
      <SliderTile
        icon={ICONS.musicNote}
        title="Music volume"
        value={app.settings().musicVolume}
        min={0}
        max={1}
        divisions={20}
        display={`${Math.round(app.settings().musicVolume * 100)}%`}
        onChange={(value) => app.updateSettings({ musicVolume: value })}
        testID="set-music-volume"
      />
      <SliderTile
        icon={ICONS.graphicEq}
        title="SFX volume"
        value={app.settings().soundEffectsVolume}
        min={0}
        max={1}
        divisions={20}
        display={`${Math.round(app.settings().soundEffectsVolume * 100)}%`}
        onChange={(value) => app.updateSettings({ soundEffectsVolume: value })}
        testID="set-sfx-volume"
      />
      <ExposedDropdown
        label="Hit sound"
        value={app.settings().hitSound}
        options={HIT_SOUND_OPTIONS}
        onChange={(value) => app.updateSettings({ hitSound: value })}
        testID="set-hit-sound"
        style={{ marginBottom: 8 }}
      />
      <EnumDropdownTile
        label="Hold hit sound timing"
        value={holdHitSoundTimingLabel(app.settings().holdHitSoundTiming)}
        options={HOLD_HIT_SOUND_TIMING_LABELS}
        onChange={(value) =>
          app.updateSettings({ holdHitSoundTiming: HOLD_HIT_SOUND_TIMING_BY_LABEL[value] ?? "both" })
        }
        testID="set-hold-hit-sound-timing"
      />
      <SwitchListTile
        title="Hit haptic feedback"
        subtitle="Short vibration when a note is cleared"
        checked={app.settings().hitTapticFeedback}
        onChange={(value) => app.updateSettings({ hitTapticFeedback: value })}
        testID="set-hit-haptic"
      />
      <EnumDropdownTile
        label="Graphics quality"
        value={graphicsQualityLabel(app.settings().graphicsQuality)}
        options={GRAPHICS_QUALITY_LABELS}
        onChange={(value) =>
          app.updateSettings({ graphicsQuality: GRAPHICS_QUALITY_BY_LABEL[value] ?? "high" })
        }
        testID="set-graphics-quality"
      />
      <SwitchListTile
        title="Storyboard effects"
        checked={app.settings().displayStoryboardEffects}
        onChange={(value) => app.updateSettings({ displayStoryboardEffects: value })}
        testID="set-storyboard-effects"
      />
      <SwitchListTile
        title="Skip music on completion"
        checked={app.settings().skipMusicOnCompletion}
        onChange={(value) => app.updateSettings({ skipMusicOnCompletion: value })}
        testID="set-skip-music"
      />
      <SliderTile
        icon={ICONS.timer}
        title="Base note offset"
        subtitle="Seconds"
        value={app.settings().baseNoteOffset}
        min={offsetMin(app.settings().baseNoteOffset)}
        max={offsetMax(app.settings().baseNoteOffset)}
        divisions={offsetDivisions(app.settings().baseNoteOffset)}
        display={`${app.settings().baseNoteOffset.toFixed(2)} s`}
        onChange={(value) => app.updateSettings({ baseNoteOffset: value })}
        testID="set-base-note-offset"
      />
      <SliderTile
        icon={ICONS.headphones}
        title="Headset note offset"
        subtitle="Seconds"
        value={app.settings().headsetNoteOffset}
        min={offsetMin(app.settings().headsetNoteOffset)}
        max={offsetMax(app.settings().headsetNoteOffset)}
        divisions={offsetDivisions(app.settings().headsetNoteOffset)}
        display={`${app.settings().headsetNoteOffset.toFixed(2)} s`}
        onChange={(value) => app.updateSettings({ headsetNoteOffset: value })}
        testID="set-headset-note-offset"
      />
      <Button
        variant="filled"
        icon={ICONS.touchApp}
        label="Global calibration"
        testID="set-global-calibration"
        onPress={() => startGlobalCalibration(app)}
        style={{ marginBottom: 8 }}
      />
      <BridgeOnlyHeader title="Bridge host" />
      <SliderTile
        icon={ICONS.tune}
        title="Level note offset"
        subtitle="Per-chart offset (seconds)"
        value={app.settings().levelNoteOffset}
        min={offsetMin(app.settings().levelNoteOffset)}
        max={offsetMax(app.settings().levelNoteOffset)}
        divisions={offsetDivisions(app.settings().levelNoteOffset)}
        display={`${app.settings().levelNoteOffset.toFixed(2)} s`}
        onChange={(value) => app.updateSettings({ levelNoteOffset: value })}
        testID="set-level-note-offset"
      />
    </>
  );
}

function GameplayTab(props: { app: AppState }) {
  const app = props.app;
  return (
    <>
      <SwitchListTile
        title="Early / late indicators"
        checked={app.settings().displayEarlyLateIndicators}
        onChange={(value) => app.updateSettings({ displayEarlyLateIndicators: value })}
        testID="set-early-late"
      />
      <HitboxSizeTile
        title="Hitbox size (tap)"
        value={app.settings().hitboxClick}
        onChange={(value) => app.updateSettings({ hitboxClick: value })}
        testID="set-hitbox-tap"
      />
      <HitboxSizeTile
        title="Hitbox size (drag)"
        value={app.settings().hitboxDrag}
        onChange={(value) => app.updateSettings({ hitboxDrag: value })}
        testID="set-hitbox-drag"
      />
      <HitboxSizeTile
        title="Hitbox size (hold)"
        value={app.settings().hitboxHold}
        onChange={(value) => app.updateSettings({ hitboxHold: value })}
        testID="set-hitbox-hold"
      />
      <HitboxSizeTile
        title="Hitbox size (flick)"
        value={app.settings().hitboxFlick}
        onChange={(value) => app.updateSettings({ hitboxFlick: value })}
        testID="set-hitbox-flick"
      />
      <SliderTile
        icon={ICONS.swapHoriz}
        title="Horizontal margin"
        value={app.settings().horizontalMargin}
        min={1}
        max={5}
        divisions={4}
        display={`${app.settings().horizontalMargin}`}
        onChange={(value) => app.updateSettings({ horizontalMargin: Math.round(value) })}
        testID="set-horizontal-margin"
      />
      <SliderTile
        icon={ICONS.swapVert}
        title="Vertical margin"
        value={app.settings().verticalMargin}
        min={1}
        max={5}
        divisions={4}
        display={`${app.settings().verticalMargin}`}
        onChange={(value) => app.updateSettings({ verticalMargin: Math.round(value) })}
        testID="set-vertical-margin"
      />
      <SwitchListTile
        title="Restrict play area aspect ratio"
        checked={app.settings().restrictPlayAreaAspectRatio}
        onChange={(value) => app.updateSettings({ restrictPlayAreaAspectRatio: value })}
        testID="set-restrict-aspect"
      />
    </>
  );
}

function VisualTab(props: { app: AppState }) {
  const app = props.app;
  return (
    <>
      <SliderTile
        icon={ICONS.radioButtonChecked}
        title="Note size"
        subtitle="Relative offset (-0.5 to 0.5)"
        value={app.settings().noteSize}
        min={-0.5}
        max={0.5}
        divisions={20}
        display={app.settings().noteSize.toFixed(2)}
        onChange={(value) => app.updateSettings({ noteSize: value })}
        testID="set-note-size"
      />
      <SliderTile
        icon={ICONS.autoAwesome}
        title="Clear effects size"
        subtitle="Relative offset (-0.5 to 0.5)"
        value={app.settings().clearEffectsSize}
        min={-0.5}
        max={0.5}
        divisions={20}
        display={app.settings().clearEffectsSize.toFixed(2)}
        onChange={(value) => app.updateSettings({ clearEffectsSize: value })}
        testID="set-clear-effects-size"
      />
      <SwitchListTile
        title="Display boundaries"
        checked={app.settings().displayBoundaries}
        onChange={(value) => app.updateSettings({ displayBoundaries: value })}
        testID="set-display-boundaries"
      />
      <SliderTile
        icon={ICONS.wallpaper}
        title="Background opacity"
        value={app.settings().coverOpacity}
        min={0}
        max={1}
        divisions={20}
        display={`${Math.round(app.settings().coverOpacity * 100)}%`}
        onChange={(value) => app.updateSettings({ coverOpacity: value })}
        testID="set-background-opacity"
      />
      <ColorHexTile
        title="Ring color"
        hex={app.settings().ringColor}
        onChange={(value) => app.updateSettings({ ringColor: value })}
        testID="set-color-ring"
      />
      <ColorHexTile
        title="Tap fill (up)"
        hex={app.settings().clickFill}
        onChange={(value) => app.updateSettings({ clickFill: value })}
        testID="set-color-click-up"
      />
      <ColorHexTile
        title="Tap fill (down)"
        hex={app.settings().clickFillAlt}
        onChange={(value) => app.updateSettings({ clickFillAlt: value })}
        testID="set-color-click-down"
      />
      <ColorHexTile
        title="Drag fill (up)"
        hex={app.settings().dragFill}
        onChange={(value) => app.updateSettings({ dragFill: value })}
        testID="set-color-drag-up"
      />
      <ColorHexTile
        title="Drag fill (down)"
        hex={app.settings().dragFillAlt}
        onChange={(value) => app.updateSettings({ dragFillAlt: value })}
        testID="set-color-drag-down"
      />
      <ColorHexTile
        title="C-drag fill (up)"
        hex={app.settings().cDragFill}
        onChange={(value) => app.updateSettings({ cDragFill: value })}
        testID="set-color-cdrag-up"
      />
      <ColorHexTile
        title="C-drag fill (down)"
        hex={app.settings().cDragFillAlt}
        onChange={(value) => app.updateSettings({ cDragFillAlt: value })}
        testID="set-color-cdrag-down"
      />
      <ColorHexTile
        title="Hold fill (up)"
        hex={app.settings().holdFill}
        onChange={(value) => app.updateSettings({ holdFill: value })}
        testID="set-color-hold-up"
      />
      <ColorHexTile
        title="Hold fill (down)"
        hex={app.settings().holdFillAlt}
        onChange={(value) => app.updateSettings({ holdFillAlt: value })}
        testID="set-color-hold-down"
      />
      <ColorHexTile
        title="Long hold fill (up)"
        hex={app.settings().longHoldFill}
        onChange={(value) => app.updateSettings({ longHoldFill: value })}
        testID="set-color-longhold-up"
      />
      <ColorHexTile
        title="Long hold fill (down)"
        hex={app.settings().longHoldFillAlt}
        onChange={(value) => app.updateSettings({ longHoldFillAlt: value })}
        testID="set-color-longhold-down"
      />
      <ColorHexTile
        title="Flick fill (up)"
        hex={app.settings().flickFill}
        onChange={(value) => app.updateSettings({ flickFill: value })}
        testID="set-color-flick-up"
      />
      <ColorHexTile
        title="Flick fill (down)"
        hex={app.settings().flickFillAlt}
        onChange={(value) => app.updateSettings({ flickFillAlt: value })}
        testID="set-color-flick-down"
      />
      <SwitchListTile
        title="Use fill color for drag child nodes"
        checked={app.settings().useFillColorForDragChildNodes}
        onChange={(value) => app.updateSettings({ useFillColorForDragChildNodes: value })}
        testID="set-drag-child-fill"
      />
      <SwitchListTile
        title="Experimental note animations"
        checked={app.settings().useExperimentalNoteAnimations}
        onChange={(value) => app.updateSettings({ useExperimentalNoteAnimations: value })}
        testID="set-note-animations"
      />
    </>
  );
}

function AdvancedTab(props: { app: AppState }) {
  const app = props.app;
  return (
    <>
      <If when={platform.os === "android"}>
        <EnumDropdownTile
          label="DSP buffer size"
          value={androidDspBufferLabel(app.settings().androidDspBufferSize)}
          options={DSP_BUFFER_LABELS}
          onChange={(value) =>
            app.updateSettings({ androidDspBufferSize: DSP_BUFFER_BY_LABEL[value] ?? -1 })
          }
          testID="set-dsp-buffer-size"
        />
      </If>
      <If when={platform.os === "android" || platform.os === "ios"}>
        <SwitchListTile
          title="Use native audio"
          checked={app.settings().useNativeAudio}
          onChange={(value) => app.updateSettings({ useNativeAudio: value })}
          testID="set-native-audio"
        />
      </If>
      <SwitchListTile
        title="Display profiler (Graphy)"
        checked={app.settings().displayProfiler}
        onChange={(value) => app.updateSettings({ displayProfiler: value })}
        testID="set-profiler"
      />
      <SwitchListTile
        title="Display note IDs"
        checked={app.settings().displayNoteIds}
        onChange={(value) => app.updateSettings({ displayNoteIds: value })}
        testID="set-note-ids"
      />
      <SwitchListTile
        title="Experimental note AR"
        checked={app.settings().useExperimentalNoteAr}
        onChange={(value) => app.updateSettings({ useExperimentalNoteAr: value })}
        testID="set-note-ar"
      />
      <SliderTile
        icon={ICONS.sync}
        title="Judgment offset"
        subtitle="Seconds"
        value={app.settings().judgmentOffset}
        min={offsetMin(app.settings().judgmentOffset)}
        max={offsetMax(app.settings().judgmentOffset)}
        divisions={offsetDivisions(app.settings().judgmentOffset)}
        display={`${app.settings().judgmentOffset.toFixed(2)} s`}
        onChange={(value) => app.updateSettings({ judgmentOffset: value })}
        testID="set-judgment-offset"
      />
      <BridgeOnlyHeader title="Bridge host" />
      <SwitchListTile
        title="Adapt HUD to safe area"
        subtitle="Moves gameplay overlay controls away from notches and cutouts"
        checked={app.settings().adaptOverlayToSafeArea}
        onChange={(value) => app.updateSettings({ adaptOverlayToSafeArea: value })}
        testID="set-safe-area"
      />
    </>
  );
}
