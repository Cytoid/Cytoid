/**
 * `screens/unity_logs_screen.dart` plus the engine-runtime strip: the live
 * runtime status, Start Runtime / Health Check controls, and the Unity log
 * entries newest first.
 */
import { computed, Scroll, Text, View } from "nsh";
import { Button, Card, useMaterialTheme } from "nsh-material";
import { errorText, type AppState } from "../app_state";
import { ICONS } from "../icons";
import { ScreenTitle, ThemedText } from "../widgets/headers";

export function UnityLogsScreen(props: { app: AppState }) {
  const app = props.app;
  const md = useMaterialTheme();
  const entries = computed(() => app.logStore.newestFirst());

  const levelColor = (level: string): string => {
    if (level === "warning") return "#FF9800";
    if (level === "error" || level === "fatal") return md.sys.color.error();
    return md.sys.color.outline();
  };

  return (
    <View style={{ flex: 1 }}>
      <View
        testID="logs-header"
        style={{
          paddingTop: 24,
          paddingHorizontal: 16,
          paddingBottom: 8,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <View style={{ flex: 1 }}>
          <ScreenTitle>Unity Logs</ScreenTitle>
        </View>
        <Button
          variant="text"
          icon={ICONS.deleteOutline}
          label="Clear"
          testID="logs-clear"
          disabled={app.logStore.count() === 0}
          onPress={() => app.logStore.clear()}
        />
      </View>
      <Card
        variant="outlined"
        testID="runtime-strip"
        style={{ marginHorizontal: 16, marginBottom: 12 }}
      >
        <View style={{ flexDirection: "column", gap: 4 }}>
          <ThemedText role="bodySmall" testID="runtime-engine">
            {"engine: " + app.engineMode()}
          </ThemedText>
          <ThemedText role="bodySmall" testID="runtime-state">
            {"state: " + (app.status()?.state ?? "unavailable")}
          </ThemedText>
          <ThemedText role="bodySmall" testID="runtime-generation">
            {"generation: " + (app.status()?.generation ?? 0)}
          </ThemedText>
          <ThemedText role="bodySmall" testID="runtime-session">
            {"session: " + (app.status()?.activeSessionId ?? "none")}
          </ThemedText>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              variant="tonal"
              label="Start Runtime"
              testID="runtime-start"
              onPress={() =>
                void app.startRuntime().catch((e) => app.showSnackbar(errorText(e)))
              }
            />
            <Button
              variant="tonal"
              label="Health Check"
              testID="runtime-health"
              onPress={() => {
                try {
                  app.sendHealthCheck();
                } catch (e) {
                  app.showSnackbar(errorText(e));
                }
              }}
            />
          </View>
        </View>
      </Card>
      <If when={app.logStore.count() === 0}>
        <View
          style={{
            flex: 1,
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            paddingHorizontal: 16,
          }}
        >
          <ThemedText style={{ textAlign: "center" }}>No Unity logs yet.</ThemedText>
          <ThemedText
            role="bodySmall"
            color={(theme) => theme.sys.color.outline()}
            style={{ textAlign: "center" }}
          >
            Start a play or wait for Unity log batches.
          </ThemedText>
        </View>
      </If>
      <If when={app.logStore.count() > 0}>
        <Scroll
          testID="logs-list"
          style={{ flex: 1 }}
          contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingBottom: 24 }}
        >
          <Each
            of={entries()}
            key={(e) =>
              `${e.timestamp}|${e.message}|${e.level}|${e.stackTrace ?? ""}|${e.sessionId ?? ""}`
            }
          >
            {(entry) => (
              <Card variant="filled" testID="log-entry" style={{ marginBottom: 8 }}>
                <View style={{ flexDirection: "column" }}>
                  <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 2,
                        borderRadius: 4,
                        backgroundColor: levelColor(entry().level) + "26",
                      }}
                    >
                      <ThemedText
                        role="labelSmall"
                        weight="700"
                        color={levelColor(entry().level)}
                        testID="log-level"
                      >
                        {entry().level.toUpperCase()}
                      </ThemedText>
                    </View>
                    <ThemedText role="bodySmall" numberOfLines={1} style={{ flex: 1 }}>
                      {new Date(entry().timestamp).toISOString()}
                    </ThemedText>
                  </View>
                  <View style={{ height: 8 }} />
                  <ThemedText role="bodyLarge" testID="log-message">
                    {entry().message}
                  </ThemedText>
                  <If when={!!entry().stackTrace}>
                    <View style={{ marginTop: 8 }}>
                      <Text
                        style={{
                          fontFamily: "monospace",
                          fontSize: 12,
                          color: md.sys.color.outline(),
                        }}
                      >
                        {entry().stackTrace}
                      </Text>
                    </View>
                  </If>
                </View>
              </Card>
            )}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}
