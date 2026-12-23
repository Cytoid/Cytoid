/**
 * `screens/result_screen.dart`: the session result summary — hero banner,
 * outcome/error/calibration/tier tiles, score and telemetry tiles, and
 * "Back to songs".
 */
import { computed, Scroll, View, Image, signal, windowSize } from "nsh";
import { Button, ListItem, TopAppBar, useMaterialTheme } from "nsh-material";
import type { AppState } from "../app_state";
import { ICONS } from "../icons";
import type { SessionResultPayload } from "../protocol";
import { levelBackgroundSrc } from "../models/example_level";
import { ThemedText } from "../widgets/headers";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

function formatScore(score: SessionResultPayload["score"]): string {
  const value = score?.score;
  return typeof value === "number" ? String(value).padStart(6, "0") : "-";
}

function formatAccuracy(score: SessionResultPayload["score"]): string {
  const value = score?.accuracy;
  return typeof value === "number" ? (value * 100).toFixed(2) + "%" : "-";
}

function formatMaxCombo(score: SessionResultPayload["score"]): string {
  return String(score?.maxCombo ?? "-");
}

function formatAverageTiming(score: SessionResultPayload["score"]): string {
  const value = score?.averageTimingError;
  return typeof value === "number" ? value.toFixed(2) + " ms" : "-";
}

function formatTierHealth(tier: Record<string, unknown>): string {
  const health = tier.health;
  const maxHealth = tier.maxHealth;
  const healthText = typeof health === "number" ? health.toFixed(1) : "—";
  const maxHealthText = typeof maxHealth === "number" ? maxHealth.toFixed(0) : "—";
  return `${healthText} / ${maxHealthText}`;
}

function formatTierValue(value: unknown): string {
  return value === undefined || value === null ? "—" : String(value);
}

export function ResultScreen(props: { app: AppState }) {
  const app = props.app;
  const md = useMaterialTheme();

  const argsRoute = computed(() => {
    const r = app.route();
    return r.kind === "result" ? r.args : null;
  });
  const isWide = computed(() => {
    const size = windowSize();
    return size.width >= 600 || size.width > size.height;
  });
  const heroFailed = signal(false);

  return (
    <View style={{ flex: 1 }}>
      <TopAppBar
        testID="result-screen"
        title="Result"
        size="small"
        leading={ICONS.close}
        onLeadingPress={() => app.popResult()}
        leadingAccessibilityLabel="Close"
        leadingTestID="result-close"
      />
      <If when={argsRoute()}>
        {(args) => (
          <View
            style={{
              flex: 1,
              paddingTop: 8,
              paddingHorizontal: 18,
              paddingBottom: 18,
              flexDirection: isWide() ? "row" : "column",
              gap: 18,
            }}
          >
            <View
              testID="result-hero"
              style={
                isWide()
                  ? {
                      flex: 5,
                      borderRadius: 8,
                      overflow: "hidden",
                      backgroundColor: md.sys.color.primaryContainer(),
                      position: "relative",
                    }
                  : {
                      height: 220,
                      borderRadius: 8,
                      overflow: "hidden",
                      backgroundColor: md.sys.color.primaryContainer(),
                      position: "relative",
                    }
              }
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
              <If when={!heroFailed()}>
                <Image
                  src={levelBackgroundSrc(args().level)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    objectFit: "cover",
                  }}
                  onError={() => heroFailed.set(true)}
                />
              </If>
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  backgroundColor: "#59000000",
                }}
              />
              <View style={{ position: "absolute", left: 18, right: 18, bottom: 18 }}>
                <ThemedText
                  role="displaySmall"
                  weight="800"
                  color="#FFFFFF"
                  testID="result-headline"
                >
                  {args().result.outcome?.kind === "completed" ? "Clear" : "Session Ended"}
                </ThemedText>
                <ThemedText color="#B3FFFFFF" numberOfLines={2} testID="result-subtitle">
                  {`${args().level.title} · ${args().difficulty.label} ${args().difficulty.level}`}
                </ThemedText>
              </View>
            </View>
            <Scroll testID="result-list" style={isWide() ? { flex: 4 } : { flex: 1 }}>
              <ListItem
                leading={ICONS.flag}
                headline="Outcome"
                trailingText={args().result.outcome?.kind ?? "unknown"}
                testID="result-outcome"
              />
              <If when={args().result.error}>
                {(error) => (
                  <ListItem
                    leading={ICONS.errorOutline}
                    headline="Error"
                    trailingText={error().message}
                    testID="result-error"
                  />
                )}
              </If>
              <If when={typeof args().result.calibration?.baseNoteOffset === "number"}>
                <ListItem
                  leading={ICONS.timer}
                  headline="Base note offset"
                  trailingText={`${args().result.calibration?.baseNoteOffset?.toFixed(3)} s`}
                  testID="result-base-note-offset"
                />
              </If>
              <If when={typeof args().result.calibration?.levelNoteOffset === "number"}>
                <ListItem
                  leading={ICONS.tune}
                  headline="Level note offset"
                  trailingText={`${args().result.calibration?.levelNoteOffset?.toFixed(2)} s`}
                  testID="result-level-note-offset"
                />
              </If>
              <If when={args().result.tier ?? null}>
                {(tier) => (
                  <View>
                    <ListItem
                      leading={ICONS.favorite}
                      headline="Final health"
                      trailingText={formatTierHealth(tier())}
                      testID="result-final-health"
                    />
                    <ListItem
                      leading={ICONS.bolt}
                      headline="Ending combo"
                      trailingText={formatTierValue(tier().combo)}
                      testID="result-ending-combo"
                    />
                    <ListItem
                      leading={ICONS.militaryTech}
                      headline="Tier id"
                      trailingText={formatTierValue(tier().tierId)}
                      testID="result-tier-id"
                    />
                    <ListItem
                      leading={ICONS.looksOne}
                      headline="Stage index"
                      trailingText={formatTierValue(tier().stageIndex)}
                      testID="result-stage-index"
                    />
                  </View>
                )}
              </If>
              <ListItem
                leading={ICONS.graphicEq}
                headline="Score"
                trailingText={formatScore(args().result.score)}
                testID="result-score"
              />
              <ListItem
                leading={ICONS.percent}
                headline="Accuracy"
                trailingText={formatAccuracy(args().result.score)}
                testID="result-accuracy"
              />
              <ListItem
                leading={ICONS.localFireDepartment}
                headline="Max combo"
                trailingText={formatMaxCombo(args().result.score)}
                testID="result-max-combo"
              />
              <ListItem
                leading={ICONS.timer}
                headline="Average timing"
                trailingText={formatAverageTiming(args().result.score)}
                testID="result-average-timing"
              />
              <ListItem
                leading={ICONS.touchApp}
                headline="Play events"
                trailingText={`${args().result.telemetry?.eventsRecorded ?? 0}`}
                testID="result-play-events"
              />
              <ListItem
                leading={ICONS.dataObject}
                headline="Telemetry bytes"
                trailingText={formatBytes(args().result.telemetry?.bytes ?? 0)}
                testID="result-telemetry-bytes"
              />
              <View style={{ height: 16 }} />
              <Button
                variant="filled"
                icon={ICONS.libraryMusic}
                label="Back to songs"
                testID="result-back"
                onPress={() => app.popResult()}
              />
            </Scroll>
          </View>
        )}
      </If>
    </View>
  );
}
