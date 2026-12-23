/**
 * `screens/mods_selection_screen.dart`: the game-mode chips (Standard,
 * Practice, Calibration; `Global calibration` and `Tier` are launched from
 * elsewhere) and the 15 mod chips with their mutual-exclusion rules.
 */
import type { AppState } from "../app_state";
import { Scroll, View } from "nsh";
import { Chip } from "nsh-material";
import {
  GAME_MODS,
  modeLabel,
  SELECTABLE_GAME_MODES,
  toggleMod,
  modWireName,
} from "../models/example_mods";
import { SectionHeader, ScreenTitle } from "../widgets/headers";

export function ModsSelectionScreen(props: { app: AppState }) {
  const app = props.app;
  return (
    <Scroll testID="mods-screen" style={{ flex: 1 }} contentStyle={{ paddingTop: 24, paddingBottom: 24, paddingLeft: 16, paddingRight: 16 }}>
      <ScreenTitle>Mods & Mode</ScreenTitle>
      <View style={{ height: 18 }} />
      <SectionHeader>Game Mode</SectionHeader>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }} testID="mode-chips">
        <Each of={SELECTABLE_GAME_MODES} key={(mode) => mode}>
          {(mode) => (
            <Chip
              testID={"mode-" + mode()}
              variant="filter"
              selectionRole="radio"
              label={modeLabel(mode())}
              selected={app.mods().gameMode === mode()}
              onPress={() => app.setMods({ ...app.mods(), gameMode: mode() })}
            />
          )}
        </Each>
      </View>
      <View style={{ height: 12 }} />
      <SectionHeader>Mods</SectionHeader>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, rowGap: 4 }} testID="mod-chips">
        <Each of={GAME_MODS} key={(mod) => mod}>
          {(mod) => (
            <Chip
              testID={"mod-" + mod()}
              variant="filter"
              label={modWireName(mod())}
              selected={app.mods().enabledMods.includes(mod())}
              onPress={() => app.setMods(toggleMod(app.mods(), mod(), !app.mods().enabledMods.includes(mod())))}
            />
          )}
        </Each>
      </View>
    </Scroll>
  );
}
