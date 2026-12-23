/**
 * The Cytoid Unity engine playground (ported from the former Flutter playground's `app.dart`):
 * five destinations (Play, Tier, Mods, Settings, Logs) under a responsive
 * Material 3 navigation suite, plus the game and result routes a play goes
 * through. The whole app shares one `AppState` (`src/app_state.ts`).
 */
import type { JSX } from "nsh";
import { mount, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { UnityEngine } from "cytoid-unity-engine";
import {
  createColorScheme,
  MaterialThemeProvider,
  NavigationSuite,
  schemeTheme,
  SnackbarHost,
  useWindowSizeClass,
  type NavigationSuiteItem,
} from "nsh-material";
import { app } from "./src/app_state";
import { ICONS } from "./src/icons";
import { LevelSelectScreen } from "./src/screens/level_select_screen";
import { ModsSelectionScreen } from "./src/screens/mods_selection_screen";
import { SettingsScreen } from "./src/screens/settings_screen";
import { TierStageDebugScreen } from "./src/screens/tier_stage_debug_screen";
import { UnityLogsScreen } from "./src/screens/unity_logs_screen";
import { GameSessionScreen } from "./src/screens/game_session_screen";
import { ResultScreen } from "./src/screens/result_screen";

/** Cytoid's seed (`ColorScheme.fromSeed(0xff00a8a8)`, the Material tonal-spot variant). */
const COLOR_SCHEME = createColorScheme("#00a8a8");
/** Dark Material 3, as the Flutter `ThemeData(brightness: Brightness.dark)`. */
const THEME = schemeTheme(COLOR_SCHEME, "dark");

/** `scaffoldBackgroundColor` of the Flutter theme. */
const SCAFFOLD_BACKGROUND = "#101415";

const DESTINATIONS: NavigationSuiteItem[] = [
  { id: "play", label: "Play", icon: ICONS.musicNote, accessibilityLabel: "Play" },
  { id: "tier", label: "Tier", icon: ICONS.militaryTech, accessibilityLabel: "Tier" },
  { id: "mods", label: "Mods", icon: ICONS.extension, accessibilityLabel: "Mods" },
  { id: "settings", label: "Settings", icon: ICONS.tune, accessibilityLabel: "Settings" },
  { id: "logs", label: "Logs", icon: ICONS.receiptLong, accessibilityLabel: "Logs" },
];

// Registered at module scope (before mount) so the engine's pre-listener buffer
// replays into the log store and the runtime status, and so the back button is
// the app's (`PopScope.canPop = false` + `_handleRootBack`).
UnityEngine.on("message", app.handleEngineMessage);
BackHandler.on("press", () => app.handleBackPress());
app.bootstrapEngine();

function ScreenFrame(props: { children?: JSX.Element }) {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: SCAFFOLD_BACKGROUND,
        paddingTop: "env(safe-area-inset-top)",
        paddingRight: "env(safe-area-inset-right)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
      }}
    >
      {props.children}
    </View>
  );
}

function Home() {
  return (
    <NavigationSuite
      testID="nav"
      items={DESTINATIONS}
      value={app.destination()}
      onChange={(id) => app.setDestination(id)}
    >
      <If when={app.destination() === "play"}>
        <LevelSelectScreen app={app} />
      </If>
      <If when={app.destination() === "tier"}>
        <TierStageDebugScreen app={app} />
      </If>
      <If when={app.destination() === "mods"}>
        <ModsSelectionScreen app={app} />
      </If>
      <If when={app.destination() === "settings"}>
        <SettingsScreen app={app} />
      </If>
      <If when={app.destination() === "logs"}>
        <UnityLogsScreen app={app} />
      </If>
    </NavigationSuite>
  );
}

function App() {
  // Above the bottom navigation bar on compact windows; at the edge otherwise.
  const sizeClass = useWindowSizeClass();
  return (
    <MaterialThemeProvider reference={THEME.reference} system={THEME.system}>
      <View style={{ flex: 1, backgroundColor: SCAFFOLD_BACKGROUND }}>
        <If when={app.route().kind === "home"}>
          <ScreenFrame>
            <Home />
          </ScreenFrame>
        </If>
        {/* The game route is a full-screen black handoff (no safe-area chrome). */}
        <If when={app.route().kind === "game"}>
          <GameSessionScreen app={app} />
        </If>
        <If when={app.route().kind === "result"}>
          <ScreenFrame>
            <ResultScreen app={app} />
          </ScreenFrame>
        </If>
        <SnackbarHost
          testID="snackbar-host"
          queue={app.snackbars()}
          onDismiss={(id) => app.dismissSnackbar(id)}
          style={{ bottom: sizeClass() === "compact" ? 96 : 16 }}
        />
      </View>
    </MaterialThemeProvider>
  );
}

mount(App);
