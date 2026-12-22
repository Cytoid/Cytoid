import { mount, Scroll, signal, Text, View } from "nsh";
import { UnityEngine } from "cytoid-unity-engine";
import {
  buildRealLevelLaunch,
  envelope,
  healthCheck,
  LEVEL_8BIT_ADVENTURER,
  LEVEL_OFFSET_GUIDE,
  parseEnvelope,
  PlaySession,
  summarize,
  VALID_LAUNCH,
  type Envelope,
  type RuntimeStatus,
  type SampleLevelConfig,
} from "./src/protocol";

const engine = UnityEngine;

interface LogRow {
  summary: string;
  detail: string;
}

const logs = signal<LogRow[]>([]);
const status = signal<RuntimeStatus | null>(readStatus());
const difficulty = signal<"easy" | "hard" | "extreme">("easy");
let activeSession: PlaySession | null = null;
/** While a PlaySession's hooks log every inbound envelope, skip the module listener's copy. */
let sessionHooksLogging = false;

function readStatus(): RuntimeStatus | null {
  try {
    return JSON.parse(engine.queryRuntimeStatus()) as RuntimeStatus;
  } catch {
    return null;
  }
}

function refreshStatus(): void {
  status.set(readStatus());
}

function appendLog(summary: string, detail: string): void {
  logs.update((rows) => [{ summary, detail }, ...rows].slice(0, 200));
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message?: unknown }).message ?? error);
  }
  return String(error);
}

function logOutbound(e: Envelope): void {
  appendLog(summarize("out", e), JSON.stringify(e, null, 2));
  refreshStatus();
}

async function guarded(action: () => void | Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    appendLog("✗ " + errorText(error), "");
  } finally {
    refreshStatus();
  }
}

function handleEngineMessage(message: string): void {
  const e = parseEnvelope(message);
  if (!e) {
    appendLog("⚠ unparsed inbound", message);
    refreshStatus();
    return;
  }
  if (!sessionHooksLogging) {
    appendLog(summarize("in", e), JSON.stringify(e, null, 2));
  }
  refreshStatus();
}

// Registered at module scope (before mount) so the engine's pre-listener
// buffer replays into the wire log and the status card.
engine.on("message", handleEngineMessage);

function scoreSummary(result: {
  score?: { score?: number; accuracy?: number; maxCombo?: number };
}): string {
  const parts: string[] = [];
  const score = result.score;
  if (score) {
    if (typeof score.score === "number") parts.push(" score=" + score.score);
    if (typeof score.accuracy === "number") parts.push(" accuracy=" + score.accuracy);
    if (typeof score.maxCombo === "number") parts.push(" maxCombo=" + score.maxCombo);
  }
  return parts.join("");
}

async function startRuntime(): Promise<void> {
  engine.ensureRuntimeStarted();
  refreshStatus();
  if (readStatus()?.state === "suspended") {
    // nsh 0.10.1's mock resumes a suspended engine on showGameSurface().
    await engine.showGameSurface();
    refreshStatus();
  }
  await engine.waitForReady(5000);
  refreshStatus();
}

function sendHealthCheck(): void {
  const e = healthCheck(status()?.activeSessionId ?? null);
  logOutbound(e);
  engine.send(JSON.stringify(e));
  refreshStatus();
}

async function startSession(): Promise<void> {
  await engine.waitForReady(3000);
  const session = new PlaySession(
    engine,
    { pollIntervalMs: 10_000 },
    {
      onSend: (e) => {
        logOutbound(e);
      },
      onInbound: (e) => {
        appendLog(summarize("in", e), JSON.stringify(e, null, 2));
        refreshStatus();
      },
    },
  );
  activeSession = session;
  sessionHooksLogging = true;
  try {
    const result = await session.run(VALID_LAUNCH);
    appendLog(
      "✓ session " + result.sessionId + " " + result.outcome.kind + scoreSummary(result),
      "",
    );
  } finally {
    sessionHooksLogging = false;
    if (activeSession === session) activeSession = null;
    refreshStatus();
  }
}

async function playSampleLevel(level: SampleLevelConfig, chartDifficulty: string): Promise<void> {
  let session: PlaySession | null = null;
  try {
    const vfsUri = engine.materializeAssetDir(level.assetPrefix, level.destSubdir);
    appendLog(`→ vfs ${vfsUri}`, "");
    engine.ensureRuntimeStarted();
    refreshStatus();
    await engine.showGameSurface();
    refreshStatus();
    await engine.waitForReady(15_000);
    refreshStatus();
    session = new PlaySession(
      engine,
      { pollIntervalMs: 10_000, firstTimeoutMs: 30_000, steadyTimeoutMs: 10_000 },
      {
        onSend: (e) => {
          logOutbound(e);
        },
        onInbound: (e) => {
          appendLog(summarize("in", e), JSON.stringify(e, null, 2));
          refreshStatus();
        },
      },
    );
    activeSession = session;
    sessionHooksLogging = true;
    const result = await session.run(
      buildRealLevelLaunch(level, chartDifficulty, vfsUri, "practice"),
    );
    appendLog(
      "✓ session " + result.sessionId + " " + result.outcome.kind + scoreSummary(result),
      "",
    );
  } finally {
    sessionHooksLogging = false;
    engine.hideGameSurface();
    if (activeSession === session) activeSession = null;
    refreshStatus();
  }
}

function cancelSession(): void {
  if (!activeSession) return;
  activeSession.cancel("userBack");
  refreshStatus();
}

function startBadSession(): void {
  const bad = { ...VALID_LAUNCH, mode: "standard" };
  const e = envelope("session.start", bad);
  logOutbound(e);
  engine.send(JSON.stringify(e));
  refreshStatus();
}

async function showSurface(): Promise<void> {
  await engine.showGameSurface();
  refreshStatus();
}

function hideSurface(): void {
  engine.hideGameSurface();
  refreshStatus();
}

function clearLog(): void {
  logs.set([]);
  refreshStatus();
}

function ActionButton(props: { label: string; onPress: () => void }) {
  return (
    <View
      onPress={props.onPress}
      role="button"
      accessibilityLabel={props.label}
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: "#2563eb",
      }}
    >
      <Text style={{ color: "#ffffff", fontSize: 14, fontWeight: "600" }}>
        {props.label}
      </Text>
    </View>
  );
}

function App() {
  return (
    <View
      style={{
        flex: 1,
        paddingTop: "env(safe-area-inset-top)",
        paddingRight: "env(safe-area-inset-right)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        backgroundColor: "#0b1020",
      }}
    >
      <View style={{ flex: 1, padding: 12, gap: 10 }}>
        <Text style={{ color: "#f8fafc", fontSize: 20, fontWeight: "bold" }}>
          Cytoid Unity Engine
        </Text>

        <View
          style={{
            padding: 12,
            borderRadius: 10,
            backgroundColor: "#111827",
            borderWidth: 1,
            borderColor: "#1f2937",
            gap: 4,
          }}
        >
          <Text style={{ color: "#e2e8f0", fontSize: 13 }}>
            {"engine: " + engine.getEngineMode()}
          </Text>
          <Text style={{ color: "#e2e8f0", fontSize: 13 }}>
            {"state: " + (status()?.state ?? "unavailable")}
          </Text>
          <Text style={{ color: "#e2e8f0", fontSize: 13 }}>
            {"generation: " + (status()?.generation ?? 0)}
          </Text>
          <Text style={{ color: "#e2e8f0", fontSize: 13 }}>
            {"session: " + (status()?.activeSessionId ?? "none")}
          </Text>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <ActionButton
            label="Start Runtime"
            onPress={() => {
              void guarded(startRuntime);
            }}
          />
          <ActionButton
            label="Health Check"
            onPress={() => {
              void guarded(sendHealthCheck);
            }}
          />
          <ActionButton
            label="Start Session"
            onPress={() => {
              void guarded(startSession);
            }}
          />
          <ActionButton
            label="Start Bad Session"
            onPress={() => {
              void guarded(startBadSession);
            }}
          />
          <ActionButton
            label="Cancel Session"
            onPress={() => {
              void guarded(cancelSession);
            }}
          />
          <ActionButton
            label="Show Surface"
            onPress={() => {
              void guarded(showSurface);
            }}
          />
          <ActionButton
            label="Hide Surface"
            onPress={() => {
              void guarded(hideSurface);
            }}
          />
          <ActionButton
            label="Clear Log"
            onPress={() => {
              void guarded(clearLog);
            }}
          />
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <ActionButton
            label="Play 8bit Adventurer"
            onPress={() => {
              void guarded(() =>
                playSampleLevel(LEVEL_8BIT_ADVENTURER, difficulty()),
              );
            }}
          />
          <ActionButton
            label="Play Offset Guide"
            onPress={() => {
              void guarded(() => playSampleLevel(LEVEL_OFFSET_GUIDE, "extreme"));
            }}
          />
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <ActionButton
            label="Easy"
            onPress={() => {
              difficulty.set("easy");
            }}
          />
          <ActionButton
            label="Hard"
            onPress={() => {
              difficulty.set("hard");
            }}
          />
          <ActionButton
            label="Extreme"
            onPress={() => {
              difficulty.set("extreme");
            }}
          />
          <Text style={{ color: "#94a3b8", fontSize: 12, alignSelf: "center" }}>
            {"8bit difficulty: " + difficulty()}
          </Text>
        </View>

        <View
          style={{
            flex: 1,
            borderRadius: 10,
            backgroundColor: "#0f172a",
            borderWidth: 1,
            borderColor: "#1f2937",
            overflow: "hidden",
          }}
        >
          <Scroll style={{ flex: 1 }} contentStyle={{ padding: 8 }}>
            <Each of={logs()} key="index">
              {(row) => (
                <View
                  style={{
                    paddingVertical: 4,
                    borderBottomWidth: 1,
                    borderBottomColor: "#1e293b",
                    gap: 2,
                  }}
                >
                  <Text style={{ color: "#e2e8f0", fontSize: 12, fontWeight: "600" }}>
                    {row().summary}
                  </Text>
                  <Text style={{ color: "#94a3b8", fontSize: 10 }}>{row().detail}</Text>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </View>
    </View>
  );
}

mount(App);
