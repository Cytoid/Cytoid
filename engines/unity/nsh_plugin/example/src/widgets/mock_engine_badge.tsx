/**
 * `widgets/mock_engine_badge.dart`: a compact amber "MOCK ENGINE" chip shown
 * on the gameplay handoff while the mock runtime answers in place of Unity
 * (per `docs/mock-engine.md`, a mock green path must never read as Unity).
 * Hidden when the engine mode is not `mock`.
 */
import { Text, View } from "nsh";
import { Icon } from "nsh-material";
import { ICONS } from "../icons";

export function MockEngineBadge(props: { engineMode: string; scenarioName?: string; testID?: string }) {
  return (
    <If when={props.engineMode === "mock"}>
      <View
        testID={props.testID}
        accessibilityLabel="Mock engine"
        role="text"
        style={{
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 5,
          paddingBottom: 5,
          backgroundColor: "#F0D060EB",
          borderRadius: 6,
          borderWidth: 1,
          borderColor: "#00000059",
        }}
      >
        <Icon icon={ICONS.science} size={14} color="#DD000000" />
        <Text
          style={{
            color: "#DD000000",
            fontSize: 11,
            fontWeight: "700",
            letterSpacing: 0.5,
          }}
        >
          {props.scenarioName ? "MOCK ENGINE · " + props.scenarioName : "MOCK ENGINE"}
        </Text>
      </View>
    </If>
  );
}
