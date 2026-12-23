/**
 * `screens/tier_stage_debug_screen.dart`: launches one Tier session with
 * manual cross-stage inputs (HP, combo) and a fixed set of tier mod chips.
 *
 * The form's values live in `AppState` (`tierForm` / `updateTierForm`): a play
 * unmounts this screen (the game and result routes replace `Home`), and the
 * user's inputs must still be there when they come back for the next stage.
 */
import { Scroll, View } from "nsh";
import { Button, Chip, ExposedDropdown, TextField } from "nsh-material";
import type { AppState, TierFormState } from "../app_state";
import { ICONS } from "../icons";
import { PLAYABLE_LEVELS } from "../models/example_level";
import { modWireName, TIER_MODS, type GameMod } from "../models/example_mods";
import { ScreenTitle, ThemedText } from "../widgets/headers";
import type { TierPlayLaunch } from "../models/example_level";

/** A whole non-negative integer (`"2"`): `"2.9"` is refused, never truncated to 2. */
const NON_NEGATIVE_INT = /^\d+$/;
/** A whole non-negative finite decimal (`"1000"`, `"0.5"`, `".5"`): no sign, exponent or second dot. */
const NON_NEGATIVE_FLOAT = /^(\d+(\.\d+)?|\.\d+)$/;

/**
 * The outcome of parsing an optional numeric field: `undefined` when left
 * blank (the field is omitted), `null` when the text is not the number it
 * should be (refused, with a snackbar), else the value.
 */
type ParsedNumber = number | undefined | null;

function parseNonNegativeInt(value: string): ParsedNumber {
  const text = value.trim();
  if (text === "") return undefined;
  return NON_NEGATIVE_INT.test(text) ? Number(text) : null;
}

function parseNonNegativeFloat(value: string): ParsedNumber {
  const text = value.trim();
  if (text === "") return undefined;
  if (!NON_NEGATIVE_FLOAT.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function TierStageDebugScreen(props: { app: AppState }) {
  const app = props.app;
  const patch = (changes: Partial<TierFormState>) => app.updateTierForm(changes);

  const startTier = async () => {
    // Read at press time: the component body runs once per mount, so a
    // snapshot taken at the top would be the one from before the first edit.
    const form = app.tierForm();
    const level = PLAYABLE_LEVELS[form.levelIndex];
    const difficulty = level.difficulties[form.difficultyIndex];

    // Every field is parsed as a whole string: a value that is not the number
    // it should be is refused with a message, never silently truncated
    // (`parseInt("2.9")` would have launched stage 2) or ignored.
    const parsedMaxHealth = parseNonNegativeFloat(form.maxHealth);
    if (parsedMaxHealth === null) {
      app.showSnackbar("maxHealth must be a non-negative number.");
      return;
    }
    if (parsedMaxHealth === undefined || parsedMaxHealth <= 0) {
      app.showSnackbar("maxHealth must be a positive number.");
      return;
    }

    const parsedStageIndex = parseNonNegativeInt(form.stageIndex);
    if (parsedStageIndex === null || parsedStageIndex === undefined) {
      app.showSnackbar("stageIndex must be a non-negative integer.");
      return;
    }

    const parsedStageCount = parseNonNegativeInt(form.stageCount);
    if (parsedStageCount === null) {
      app.showSnackbar("stageCount must be a non-negative integer.");
      return;
    }

    const parsedInitialHealth = parseNonNegativeFloat(form.initialHealth);
    if (parsedInitialHealth === null) {
      app.showSnackbar("initialHealth must be a non-negative number.");
      return;
    }

    const parsedInitialCombo = parseNonNegativeInt(form.initialCombo);
    if (parsedInitialCombo === null) {
      app.showSnackbar("initialCombo must be a non-negative integer.");
      return;
    }

    const trimmedTierId = form.tierId.trim();
    const trimmedIntroLabel = form.introLabel.trim();
    const tierPlay: TierPlayLaunch = {
      tierId: trimmedTierId === "" ? undefined : trimmedTierId,
      stageIndex: parsedStageIndex,
      stageCount: parsedStageCount,
      maxHealth: parsedMaxHealth,
      initialHealth: parsedInitialHealth,
      initialCombo: parsedInitialCombo,
      introLabel: trimmedIntroLabel === "" ? undefined : trimmedIntroLabel,
    };

    const returned = await app.pushGame({
      level,
      difficulty,
      options: {
        mods: { gameMode: "tier", enabledMods: form.tierMods },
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
        value={PLAYABLE_LEVELS[app.tierForm().levelIndex].title}
        options={PLAYABLE_LEVELS.map((l) => l.title)}
        onChange={(v) => {
          const index = PLAYABLE_LEVELS.findIndex((l) => l.title === v);
          if (index >= 0) {
            patch({
              levelIndex: index,
              difficultyIndex: PLAYABLE_LEVELS[index].difficulties.length - 1,
            });
          }
        }}
      />
      <View style={{ height: 12 }} />
      <ExposedDropdown
        label="Difficulty"
        testID="tier-difficulty"
        value={PLAYABLE_LEVELS[app.tierForm().levelIndex].difficulties[app.tierForm().difficultyIndex].label}
        options={PLAYABLE_LEVELS[app.tierForm().levelIndex].difficulties.map((d) => d.label)}
        onChange={(v) => {
          const level = PLAYABLE_LEVELS[app.tierForm().levelIndex];
          const index = level.difficulties.findIndex((d) => d.label === v);
          if (index >= 0) patch({ difficultyIndex: index });
        }}
      />
      <View style={{ height: 20 }} />
      <TextField
        label="tierId (echo)"
        testID="tier-id"
        value={app.tierForm().tierId}
        onChange={(e) => patch({ tierId: e.value })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="stageIndex"
        testID="tier-stage-index"
        value={app.tierForm().stageIndex}
        onChange={(e) => patch({ stageIndex: e.value.replace(/[^0-9.]/g, "") })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="stageCount (optional)"
        testID="tier-stage-count"
        value={app.tierForm().stageCount}
        onChange={(e) => patch({ stageCount: e.value.replace(/[^0-9.]/g, "") })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="maxHealth"
        testID="tier-max-health"
        value={app.tierForm().maxHealth}
        onChange={(e) => patch({ maxHealth: e.value.replace(/[^0-9.]/g, "") })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="initialHealth"
        testID="tier-initial-health"
        value={app.tierForm().initialHealth}
        onChange={(e) => patch({ initialHealth: e.value.replace(/[^0-9.]/g, "") })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="initialCombo"
        testID="tier-initial-combo"
        value={app.tierForm().initialCombo}
        onChange={(e) => patch({ initialCombo: e.value.replace(/[^0-9.]/g, "") })}
        style={{ marginBottom: 10 }}
      />
      <TextField
        label="introLabel (optional)"
        testID="tier-intro-label"
        value={app.tierForm().introLabel}
        onChange={(e) => patch({ introLabel: e.value })}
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
              selected={app.tierForm().tierMods.includes(mod())}
              onPress={() => {
                const m = mod();
                // Read fresh: a read-modify-write must not build on a stale snapshot.
                const current = app.tierForm().tierMods;
                patch({
                  tierMods: current.includes(m) ? current.filter((x) => x !== m) : [...current, m],
                });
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
