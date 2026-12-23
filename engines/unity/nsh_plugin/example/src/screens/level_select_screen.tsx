/**
 * `screens/level_select_screen.dart`: the bundled song grid, the current
 * game mode / mods summary strip, and one card per level with a play button
 * per difficulty.
 */
import { computed, Scroll, View, Image, signal, windowSize } from "nsh";
import { Button, Card, Chip, useMaterialTheme } from "nsh-material";
import type { AppState } from "../app_state";
import { ICONS } from "../icons";
import {
  levelBackgroundSrc,
  PLAYABLE_LEVELS,
  type ExampleDifficulty,
  type ExampleLevel,
} from "../models/example_level";
import { modeLabel, modWireName } from "../models/example_mods";
import { ScreenTitle, ThemedText } from "../widgets/headers";

export function LevelSelectScreen(props: { app: AppState }) {
  const app = props.app;
  const md = useMaterialTheme();
  const failed = signal<Record<string, boolean>>({});
  const cols = computed(() => {
    const width = windowSize().width;
    return width >= 1180 ? 3 : width >= 600 ? 2 : 1;
  });

  const play = (level: ExampleLevel, difficulty: ExampleDifficulty) => {
    void app.pushGame({
      level,
      difficulty,
      options: { mods: app.mods() },
      onCalibrationResult: (r) => app.handleCalibrationResult(r),
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: 8, paddingHorizontal: 18 }}>
        <ScreenTitle role="headlineMedium" testID="play-title">
          Cytoid
        </ScreenTitle>
      </View>
      <View
        testID="play-summary"
        style={{
          paddingHorizontal: 18,
          paddingBottom: 8,
          flexDirection: "row",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <Chip
          variant="filter"
          selected
          label={modeLabel(app.mods().gameMode)}
          testID="play-mode-chip"
        />
        <Chip
          variant="assist"
          label={
            app.mods().enabledMods.length
              ? app.mods().enabledMods.map(modWireName).join(", ")
              : "No mods"
          }
          testID="play-mods-chip"
        />
      </View>
      <Scroll
        testID="level-select-screen"
        style={{ flex: 1 }}
        contentStyle={{ paddingTop: 8, paddingBottom: 24, paddingLeft: 11, paddingRight: 11 }}
      >
        <If when={PLAYABLE_LEVELS.length === 0}>
          <View style={{ alignItems: "center", justifyContent: "center", paddingTop: 24 }}>
            <ThemedText style={{ textAlign: "center" }}>
              Failed to load levels: no bundled levels
            </ThemedText>
          </View>
        </If>
        <If when={PLAYABLE_LEVELS.length > 0}>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            <Each of={PLAYABLE_LEVELS} key={(level) => level.id}>
              {(level) => (
                <View style={{ width: `${100 / cols()}%`, paddingHorizontal: 7, paddingBottom: 14 }}>
                  <Card
                    variant="filled"
                    testID={"level-card-" + level().id}
                    onPress={() => play(level(), level().difficulties[0])}
                    style={{
                      minHeight: 196,
                      borderRadius: 12,
                      padding: 0,
                      overflow: "hidden",
                      backgroundColor: md.sys.color.surfaceContainerHighest(),
                    }}
                  >
                    <View
                      style={{
                        flex: 1,
                        margin: -16,
                        position: "relative",
                        overflow: "hidden",
                      }}
                    >
                      <View
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          backgroundColor: md.sys.color.primaryContainer(),
                        }}
                      />
                      <If when={!failed()[level().id]}>
                        <Image
                          src={levelBackgroundSrc(level())}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            objectFit: "cover",
                          }}
                          onError={() =>
                            failed.update((m) => ({ ...m, [level().id]: true }))
                          }
                        />
                      </If>
                      <View
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          backgroundImage: "linear-gradient(to bottom, transparent, #ee000000)",
                        }}
                      />
                      <View
                        style={{
                          flex: 1,
                          minHeight: 196,
                          padding: 16,
                          justifyContent: "flex-end",
                          gap: 12,
                        }}
                      >
                        <View style={{ gap: 4 }}>
                          <ThemedText
                            role="headlineSmall"
                            weight="700"
                            color="#FFFFFF"
                            numberOfLines={1}
                            testID={"level-" + level().id + "-title"}
                          >
                            {level().title}
                          </ThemedText>
                          <ThemedText role="bodyMedium" color="#B3FFFFFF" numberOfLines={1}>
                            {level().artist} · Chart: {level().charter}
                          </ThemedText>
                        </View>
                        <View
                          style={{
                            flexDirection: "row",
                            flexWrap: "wrap",
                            gap: 8,
                          }}
                        >
                          <Each of={level().difficulties} key={(d) => d.type}>
                            {(d) => (
                              <Button
                                variant="tonal"
                                icon={ICONS.playArrow}
                                label={`${d().label} ${d().level}`}
                                testID={`level-${level().id}-${d().type}`}
                                onPress={() => play(level(), d())}
                              />
                            )}
                          </Each>
                        </View>
                      </View>
                    </View>
                  </Card>
                </View>
              )}
            </Each>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
