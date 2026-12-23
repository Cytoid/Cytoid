/**
 * `screens/tier_stage_debug_screen.dart`: launches one Tier session with
 * manual cross-stage inputs (HP, combo) and a fixed set of tier mod chips.
 */
import { signal, Scroll, View } from "nsh";
import { Button, Chip, ExposedDropdown, TextField } from "nsh-material";
import type { AppState } from "../app_state";
import { ICONS } from "../icons";
import { PLAYABLE_LEVELS } from "../models/example_level";
import { modWireName, TIER_MODS, type GameMod } from "../models/example_mods";
import { ScreenTitle, ThemedText } from "../widgets/headers";

function intOrUndefined(value: string): number | undefined {
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function floatOrUndefined(value: string): number | undefined {
  const parsed = Number.parseFloat(value.trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function TierStageDebugScreen(props: { app: AppState }) {
  const app = props.app;

  const selectedLevelIndex = signal(0);
  const selectedDifficultyIndex = signal(PLAYABLE_LEVELS[0].difficulties.length - 1);
  const tierId = signal("example-tier");
  const stageIndex = signal("0");
  const stageCount = signal("3");
  const maxHealth = signal("1000");
  const initialHealth = signal("700");
  const initialCombo = signal("0");
  const introLabel = signal("");
  const tierMods = signal<readonly GameMod[]>([]);

  const startTier = async () => {
    const level = PLAYABLE_LEVELS[selectedLevelIndex()];
    const difficulty = level.difficulties[selectedDifficultyIndex()];

    const parsedMaxHealth = Number.parseFloat(maxHealth().trim());
    if (Number.isNaN(parsedMaxHealth) || parsedMaxHealth <= 0) {
      app.showSnackbar("maxHealth must be a positive number.");
      return;
    }

    const parsedStageIndex = Number.parseInt(stageIndex().trim(), 10);
    if (Number.isNaN(parsedStageIndex) || parsedStageIndex < 0) {
      app.showSnackbar("stageIndex must be a non-negative integer.");
      return;
    }

    const trimmedTierId = tierId().trim();
    const trimmedIntroLabel = introLabel().trim();
    const tierPlay = {
      tierId: trimmedTierId === "" ? undefined : trimmedTierId,
      stageIndex: parsedStageIndex,
      stageCount: intOrUndefined(stageCount()),
      maxHealth: parsedMaxHealth,
      initialHealth: floatOrUndefined(initialHealth()),
      initialCombo: intOrUndefined(initialCombo()),
      introLabel: trimmedIntroLabel === "" ? undefined : trimmedIntroLabel,
    };

    const returned = await app.pushGame({
      level,
      difficulty,
      options: {
        mods: { gameMode: "tier", enabledMods: tierMods() },
        tierPlay,
      },
    });
    if (returned && returned.outcome?.kind === "tierRetry") {
      app.showSnackbar("User want to retry the tier.");
    }
  };

  return (
    <Scroll
      testID="tier-screen"
      style={{ flex: 1 }}
      contentStyle={{ paddingTop: 24, paddingBottom: 24, paddingLeft: 18, paddingRight: 18 }}
    >
      <ScreenTitle>Tier stage debug</ScreenTitle>
      <View style={{ height: 8 }} />
      <ThemedText role="bodyMedium">
        Launch one Tier session with manual cross-stage inputs (HP, combo). The core does not
        advance stages automatically.
      </ThemedText>
      <View style={{ height: 20 }} />
      <ExposedDropdown
        label="Level"
        testID="tier-level"
        value={PLAYABLE_LEVELS[selectedLevelIndex()].title}
        options={PLAYABLE_LEVELS.map((l) => l.title)}
        onChange={(v) => {
          const index = PLAYABLE_LEVELS.findIndex((l) => l.title === v);
          if (index >= 0) {
            selectedLevelIndex.set(index);
            selectedDifficultyIndex.set(PLAYABLE_LEVELS[index].difficulties.length - 1);
          }
        }}
      />
      <View style={{ height: 12 }} />
      <ExposedDropdown
        label="Difficulty"
        testID="tier-difficulty"
        value={
          PLAYABLE_LEVELS[selectedLevelIndex()].difficulties[selectedDifficultyIndex()].label
        }
        options={PLAYABLE_LEVELS[selectedLevelIndex()].difficulties.map((d) => d.label)}
        onChange={(v) => {
          const level = PLAYABLE_LEVELS[selectedLevelIndex()];
          const index = level.difficulties.findIndex((d) => d.label === v);
          if (index >= 0) selectedDifficultyIndex.set(index);
        }}
      />
      <View style={{ height: 20 }} />
      <TextField
        label="tierId (echo)"
        testID="tier-id"
        value={tierId()}
        onChange={(e) => tierId.set(e.value)}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="stageIndex"
        testID="tier-stage-index"
        value={stageIndex()}
        onChange={(e) => stageIndex.set(e.value.replace(/[^0-9.]/g, ""))}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="stageCount (optional)"
        testID="tier-stage-count"
        value={stageCount()}
        onChange={(e) => stageCount.set(e.value.replace(/[^0-9.]/g, ""))}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="maxHealth"
        testID="tier-max-health"
        value={maxHealth()}
        onChange={(e) => maxHealth.set(e.value.replace(/[^0-9.]/g, ""))}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="initialHealth"
        testID="tier-initial-health"
        value={initialHealth()}
        onChange={(e) => initialHealth.set(e.value.replace(/[^0-9.]/g, ""))}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="initialCombo"
        testID="tier-initial-combo"
        value={initialCombo()}
        onChange={(e) => initialCombo.set(e.value.replace(/[^0-9.]/g, ""))}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="introLabel (optional)"
        testID="tier-intro-label"
        value={introLabel()}
        onChange={(e) => introLabel.set(e.value)}
        style={{ marginBottom: 10 }}
      />
      <View style={{ height: 12 }} />
      <ThemedText role="titleMedium">Tier mods</ThemedText>
      <View style={{ height: 8 }} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Each of={TIER_MODS} key={(mod) => mod}>
          {(mod) => (
            <Chip
              variant="filter"
              label={modWireName(mod())}
              testID={"tier-mod-" + mod()}
              selected={tierMods().includes(mod())}
              onPress={() => {
                const m = mod();
                const current = tierMods();
                tierMods.set(
                  current.includes(m) ? current.filter((x) => x !== m) : [...current, m],
                );
              }}
            />
          )}
        </Each>
      </View>
      <View style={{ height: 24 }} />
      <Button
        variant="filled"
        icon={ICONS.playArrow}
        label="Start Tier session"
        testID="tier-start"
        fullWidth
        onPress={() => void startTier()}
      />
    </Scroll>
  );
}
