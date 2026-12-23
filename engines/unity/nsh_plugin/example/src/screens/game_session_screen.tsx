/**
 * `screens/game_session_screen.dart`: the full-screen black gameplay handoff.
 * The orchestration lives in `AppState.runGameSession`; this screen renders
 * the handoff status, the mock-engine badge, the progress spinner and Cancel.
 */
import { View } from "nsh";
import { Button, CircularProgress } from "nsh-material";
import type { AppState } from "../app_state";
import { ICONS } from "../icons";
import { MockEngineBadge } from "../widgets/mock_engine_badge";
import { ThemedText } from "../widgets/headers";

export function GameSessionScreen(props: { app: AppState }) {
  const app = props.app;
  return (
    <View testID="game-screen" style={{ flex: 1, backgroundColor: "#000000" }}>
      <View style={{ position: "absolute", top: 18, left: 0, right: 0, alignItems: "center" }}>
        <MockEngineBadge engineMode={app.engineMode()} testID="mock-engine-badge" />
      </View>
      <View
        style={{
          position: "absolute",
          right: 24,
          bottom: 18,
          backgroundColor: "#48000000",
          borderRadius: 6,
          borderWidth: 1,
          borderColor: "#14FFFFFF",
          paddingHorizontal: 10,
          paddingVertical: 6,
        }}
      >
        <ThemedText role="labelSmall" weight="500" color="#6BFFFFFF" testID="game-status">
          {app.handoff().phase}
        </ThemedText>
      </View>
      <If when={app.handoff().active}>
        <View
          testID="game-progress"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <CircularProgress size={28} color="#FFFFFF" />
        </View>
      </If>
      <Button
        variant="text"
        label="Cancel"
        icon={ICONS.close}
        testID="game-cancel"
        style={{ position: "absolute", left: 16, bottom: 12 }}
        onPress={() => void app.cancelGame()}
      />
    </View>
  );
}
