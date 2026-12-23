/**
 * Typed helpers for the `cytoid.game-core.v2` host protocol
 * (`docs/host-protocol-v2.md`): wire envelopes, the valid playground launch,
 * short wire-log summaries, and `PlaySession` (the session orchestration with
 * the host-side `health.check` watchdog).
 */
import type { UnityEngine } from "cytoid-unity-engine";

export const SCHEMA = "cytoid.game-core.v2";

export type RuntimeState =
  | "unavailable"
  | "starting"
  | "ready"
  | "busy"
  | "suspended"
  | "failed";

export interface GameCoreError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface RuntimeStatus {
  engine: string;
  mode: string;
  state: RuntimeState;
  generation: number;
  activeSessionId?: string;
  error?: GameCoreError;
}

export type WireType =
  | "engine.ready"
  | "engine.error"
  | "health.check"
  | "health.ok"
  | "settings.apply"
  | "settings.applied"
  | "session.start"
  | "session.started"
  | "session.cancel"
  | "session.telemetry"
  | "session.result"
  | "session.failed"
  | "logs.batch";

const WIRE_TYPES: readonly WireType[] = [
  "engine.ready",
  "engine.error",
  "health.check",
  "health.ok",
  "settings.apply",
  "settings.applied",
  "session.start",
  "session.started",
  "session.cancel",
  "session.telemetry",
  "session.result",
  "session.failed",
  "logs.batch",
];

export interface Envelope<T = Record<string, unknown>> {
  schema: typeof SCHEMA;
  id: string;
  type: WireType;
  payload: T;
}

/** A fresh envelope correlation id: RFC 4122 v4 shaped. */
export function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = "0123456789abcdef";
  let out = "";
  for (const ch of "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx") {
    if (ch === "-") {
      out += "-";
    } else if (ch === "x") {
      out += hex[Math.floor(Math.random() * 16)];
    } else {
      out += hex[(Math.floor(Math.random() * 4) | 8)];
    }
  }
  return out;
}

export function envelope(type: WireType, payload: unknown, id = newId()): Envelope {
  return {
    schema: SCHEMA,
    id,
    type,
    payload: payload as Record<string, unknown>,
  };
}

/** Decodes a wire JSON string; `null` on malformed JSON or a non-v2 shape. */
export function parseEnvelope(json: string): Envelope | null {
  if (typeof json !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (obj.schema !== SCHEMA) return null;
  if (typeof obj.id !== "string") return null;
  if (typeof obj.type !== "string" || !(WIRE_TYPES as readonly string[]).includes(obj.type)) {
    return null;
  }
  const payload = obj.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  return {
    schema: SCHEMA,
    id: obj.id,
    type: obj.type as WireType,
    payload: payload as Record<string, unknown>,
  };
}

export function healthCheck(activeSessionId?: string | null): Envelope {
  const payload: Record<string, unknown> = {};
  if (activeSessionId) payload.activeSessionId = activeSessionId;
  return envelope("health.check", payload);
}

export type CancelReason =
  | "userBack"
  | "hostNavigation"
  | "appBackgrounded"
  | "surfaceLost"
  | "unknown";

export function sessionCancel(id: string, reason: CancelReason = "userBack"): Envelope {
  return envelope("session.cancel", { reason }, id);
}

export function settingsApply(payload: Record<string, unknown>): Envelope {
  return envelope("settings.apply", payload);
}

export type SessionMode =
  | "ranked"
  | "practice"
  | "calibration"
  | "globalCalibration"
  | "tier";

export interface MusicSection {
  path: string;
}

export interface StoryboardSection {
  path: string;
  localizations?: Record<string, string>;
}

export interface ChartSection {
  type: string;
  name?: string;
  difficulty: number;
  path: string;
  music_override?: MusicSection;
  storyboard?: StoryboardSection;
}

export interface LevelMetaPayload {
  schema_version: number;
  version: number;
  id: string;
  title: string;
  title_localized?: string;
  artist: string;
  artist_localized?: string;
  artist_source?: string;
  illustrator?: string;
  illustrator_source?: string;
  charter?: string;
  storyboarder?: string;
  music: MusicSection;
  music_preview?: MusicSection;
  background?: MusicSection;
  charts: ChartSection[];
}

export interface SessionStartPayload {
  mode: SessionMode | string;
  level: {
    meta: LevelMetaPayload;
    selectedDifficulty: string;
    assets: {
      vfsUri: string;
      chartPath: string;
      musicPath: string;
      storyboardPath?: string;
      checksum?: Record<string, unknown>;
    };
  };
  mods: string[];
  settings: {
    profile: Record<string, unknown>;
    runtime: Record<string, unknown>;
    visual: Record<string, unknown>;
    audio: Record<string, unknown>;
    noteStyle: Record<string, unknown>;
  };
  options: { recordPlayEvents: boolean };
  tier?: Record<string, unknown>;
}

/** The valid playground launch payload the mock (and Unity) accepts. */
export const VALID_LAUNCH: SessionStartPayload = {
  mode: "ranked",
  level: {
    meta: {
      schema_version: 1,
      version: 1,
      id: "playground.level",
      title: "Playground",
      artist: "nsh",
      music: { path: "music.ogg" },
      charts: [{ type: "hard", difficulty: 14, path: "charts/hard.json" }],
    },
    selectedDifficulty: "hard",
    assets: {
      vfsUri: "file:///tmp/playground/",
      chartPath: "charts/hard.json",
      musicPath: "music.ogg",
    },
  },
  mods: [],
  settings: { profile: {}, runtime: {}, visual: {}, audio: {}, noteStyle: {} },
  options: { recordPlayEvents: false },
};

/** A complete v2 settings snapshot (all 5 groups, every field populated). */
export const DEFAULT_V2_SETTINGS = {
  profile: {
    language: "zh-CN",
    baseNoteOffset: 0,
    levelNoteOffset: 0,
    headsetNoteOffset: -0.05,
    judgmentOffset: 0,
    hitTapticFeedback: true,
    menuTapticFeedback: true,
  },
  runtime: {
    musicVolume: 0.85,
    soundEffectsVolume: 1.0,
  },
  visual: {
    noteSize: 0,
    horizontalMargin: 1,
    verticalMargin: 1,
    restrictPlayAreaAspectRatio: true,
    coverOpacity: 0.15,
    displayStoryboardEffects: true,
    displayBoundaries: false,
    skipMusicOnCompletion: false,
    displayEarlyLateIndicators: true,
    displayNoteIds: false,
    useExperimentalNoteAr: false,
    useExperimentalNoteAnimations: false,
    clearEffectsSize: 1.0,
    displayProfiler: false,
    adaptOverlayToSafeArea: true,
    graphicsQuality: "high",
  },
  audio: {
    hitSound: "click1",
    holdHitSoundTiming: "both",
    useNativeAudio: false,
    androidDspBufferSize: -1,
  },
  noteStyle: {
    hitboxSizes: {
      click: "large",
      hold: "large",
      longHold: "large",
      dragHead: "large",
      dragChild: "large",
      flick: "medium",
      cDragHead: "large",
      cDragChild: "large",
    },
    ringColors: {
      click: "#FFFFFF",
      hold: "#FFFFFF",
      longHold: "#FFFFFF",
      dragHead: "#FFFFFF",
      dragChild: "#FFFFFF",
      flick: "#FFFFFF",
      cDragHead: "#FFFFFF",
      cDragChild: "#FFFFFF",
    },
    fillColors: {
      click: "#35A7FF",
      hold: "#35A7FF",
      longHold: "#F2C85A",
      dragHead: "#39E59E",
      dragChild: "#39E59E",
      flick: "#35A7FF",
      cDragHead: "#39E59E",
      cDragChild: "#39E59E",
    },
    fillColorsAlt: {
      click: "#FF5964",
      hold: "#FF5964",
      longHold: "#F2C85A",
      dragHead: "#39E59E",
      dragChild: "#39E59E",
      flick: "#FF5964",
      cDragHead: "#39E59E",
      cDragChild: "#39E59E",
    },
    useFillColorForDragChildNodes: true,
  },
};

export interface SampleLevelConfig {
  meta: LevelMetaPayload;
  assetPrefix: string;
  destSubdir: string;
}

/** Bundled sample level: 8bit Adventurer (io.cytoid.8bit_adventurer). */
export const LEVEL_8BIT_ADVENTURER: SampleLevelConfig = {
  meta: {
    version: 2,
    schema_version: 2,
    id: "io.cytoid.8bit_adventurer",
    title: "8bit Adventurer",
    artist: "Lime",
    artist_source: "https://soundcloud.com/kanki2/8bit-adventurer",
    illustrator: "Frantzz",
    illustrator_source: "https://twitter.com/Iriss_frantzz",
    charter: "TAR1412 vs HUNTER",
    storyboarder: "TAR1412",
    music: { path: "music.mp3" },
    music_preview: { path: "preview.mp3" },
    background: { path: "bg.jpg" },
    charts: [
      {
        type: "easy",
        difficulty: 4,
        path: "ez.txt",
        storyboard: { path: "storyboard_ez.json" },
      },
      {
        type: "hard",
        difficulty: 8,
        path: "hd.txt",
        storyboard: { path: "storyboard_ez.json" },
      },
      {
        type: "extreme",
        difficulty: 14,
        path: "ex.txt",
        storyboard: { path: "storyboard.json" },
      },
    ],
  },
  assetPrefix: "Levels/io.cytoid.8bit_adventurer.cytoidlevel",
  destSubdir: "levels/io.cytoid.8bit_adventurer",
};

/** Bundled sample level: Offset Setting Guide (teages.offset_guide). */
export const LEVEL_OFFSET_GUIDE: SampleLevelConfig = {
  meta: {
    version: 3,
    schema_version: 2,
    id: "teages.offset_guide",
    title: "Offset Setting Guide",
    artist: "Teages",
    illustrator: "Teages",
    charter: "Teages",
    music: { path: "music.ogg" },
    music_preview: { path: "preview.ogg" },
    background: { path: "background.png" },
    charts: [
      {
        type: "extreme",
        name: "Offset test",
        difficulty: 0,
        path: "Chart.txt",
      },
    ],
  },
  assetPrefix: "levels/offset_guide",
  destSubdir: "levels/offset_guide",
};

/** Builds a real v2 `session.start` payload for a bundled sample level. */
export function buildRealLevelLaunch(
  level: SampleLevelConfig,
  difficulty: string,
  vfsUri: string,
  mode: SessionMode = "practice",
): SessionStartPayload {
  const chart = level.meta.charts.find((c) => c.type === difficulty);
  if (!chart) {
    throw new Error(`Level ${level.meta.id} has no ${difficulty} chart`);
  }
  const assets: {
    vfsUri: string;
    chartPath: string;
    musicPath: string;
    storyboardPath?: string;
  } = {
    vfsUri,
    chartPath: chart.path,
    musicPath: chart.music_override?.path ?? level.meta.music.path,
  };
  if (chart.storyboard?.path) {
    assets.storyboardPath = chart.storyboard.path;
  }
  return {
    mode,
    level: {
      meta: level.meta,
      selectedDifficulty: difficulty,
      assets,
    },
    mods: [],
    settings: DEFAULT_V2_SETTINGS,
    options: { recordPlayEvents: false },
  };
}

export type SessionOutcomeKind =
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected"
  | "tierRetry"
  | "calibration";

export interface SessionOutcome {
  kind: SessionOutcomeKind | string;
  reason?: string;
  tierId?: string;
  stageIndex?: number;
}

export interface LevelResultPayload {
  id: string;
  title: string;
  difficulty: string;
  difficultyLevel: number;
}

export interface ScorePayload {
  score: number;
  accuracy: number;
  maxCombo: number;
  gradeCounts: Record<string, number>;
  early: number;
  late: number;
  averageTimingError?: number;
  standardTimingError?: number;
}

export interface SessionResultFlags {
  usedAutoMod: boolean;
}

export interface SessionResultTelemetry {
  available: boolean;
  eventsRecorded: number;
  bytes: number;
}

export interface SessionResultPayload {
  sessionId: string;
  mode: string;
  mods: string[];
  outcome: SessionOutcome;
  level?: LevelResultPayload;
  score?: ScorePayload;
  calibration?: { baseNoteOffset?: number; levelNoteOffset?: number };
  tier?: Record<string, unknown>;
  flags: SessionResultFlags;
  telemetry: SessionResultTelemetry;
  error?: GameCoreError;
  timestamp: number;
}

function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function payloadRecord(
  payload: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const value = payload[key];
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** A short one-line wire log summary, e.g. `← engine.ready gen=1`. */
export function summarize(direction: "out" | "in", e: Envelope): string {
  if (direction === "out") {
    return `→ ${e.type} id=${e.id}`;
  }
  const p = e.payload;
  switch (e.type) {
    case "engine.ready":
      return `← engine.ready gen=${String(p.generation ?? "?")}`;
    case "session.started":
      return `← session.started id=${e.id}`;
    case "logs.batch": {
      const entries = Array.isArray(p.logs) ? p.logs.length : 0;
      return `← logs.batch ${entries} ${entries === 1 ? "entry" : "entries"}`;
    }
    case "session.result": {
      const outcome = payloadRecord(p, "outcome");
      const kind = outcome ? payloadString(outcome, "kind") ?? "unknown" : "unknown";
      const parts = [`← session.result ${kind}`];
      const score = payloadRecord(p, "score");
      if (score && typeof score.score === "number") parts.push(`score=${score.score}`);
      const reason = outcome ? payloadString(outcome, "reason") : undefined;
      if (reason) parts.push(`reason=${reason}`);
      const error = payloadRecord(p, "error");
      if (error) {
        const code = payloadString(error, "code");
        if (code) parts.push(`code=${code}`);
      }
      return parts.join(" ");
    }
    case "health.ok":
      return `← health.ok state=${payloadString(p, "state") ?? "unknown"}`;
    case "engine.error": {
      const error = payloadRecord(p, "error");
      return `← engine.error ${error ? payloadString(error, "code") ?? "unknown" : "unknown"}`;
    }
    case "settings.applied":
      return `← settings.applied applied=${String(p.applied ?? false)}`;
    case "session.failed": {
      const error = payloadRecord(p, "error");
      return `← session.failed ${error ? payloadString(error, "code") ?? "unknown" : "unknown"}`;
    }
    case "session.telemetry":
      return `← session.telemetry id=${e.id}`;
    default:
      return `← ${e.type} id=${e.id}`;
  }
}

/** Thrown when a session terminates via `session.failed` or a rejected start. */
export class CytoidGameCoreSessionFailedException extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(code + ": " + message);
    this.name = "CytoidGameCoreSessionFailedException";
    this.code = code;
  }
}

export interface PlaySessionOptions {
  pollIntervalMs?: number;
  firstTimeoutMs?: number;
  steadyTimeoutMs?: number;
}

export interface PlaySessionHooks {
  onSend?: (e: Envelope) => void;
  onInbound?: (e: Envelope) => void;
}

/** What the host asks of the engine beyond `send` / `on`: `clearActiveSession` is on
 * every bridge built with #6 (the watchdog's cleanup); an older one lacks it. */
interface SendableEngine {
  send(envelopeJson: string): void;
  on(event: string, listener: (message: string) => void): () => void;
  clearActiveSession?(sessionId: string): void;
}

/**
 * One v2 gameplay session: sends `session.start` (with `sessionId` as the
 * envelope id), resolves with the matching `session.result`, rejects with
 * `CytoidGameCoreSessionFailedException` on `session.failed` / rejected start,
 * and arms the host-side `health.check` watchdog the moment `session.start` is
 * sent — an engine that never answers the start must not hang the host either.
 * Mirrors `play_session.dart` + `health_check_watchdog_config.dart`.
 */
export class PlaySession {
  readonly sessionId: string;
  private readonly engine: typeof UnityEngine;
  private readonly pollIntervalMs: number;
  private readonly firstTimeoutMs: number;
  private readonly steadyTimeoutMs: number;
  private readonly hooks: PlaySessionHooks;

  constructor(
    engine: typeof UnityEngine,
    options: PlaySessionOptions = {},
    hooks: PlaySessionHooks = {},
  ) {
    this.engine = engine;
    this.sessionId = newId();
    this.pollIntervalMs = options.pollIntervalMs ?? 10_000;
    this.firstTimeoutMs = options.firstTimeoutMs ?? 30_000;
    this.steadyTimeoutMs = options.steadyTimeoutMs ?? 10_000;
    this.hooks = hooks;
  }

  run(launch: SessionStartPayload): Promise<SessionResultPayload> {
    const sessionId = this.sessionId;
    const engine = this.engine as unknown as SendableEngine;
    return new Promise<SessionResultPayload>((resolve, reject) => {
      let settled = false;
      let started = false;
      let isFirstCheck = true;
      let lastEngineEnvelopeAt: number | null = null;
      let pollTimer: number | undefined;
      let abortActiveCheck: (() => void) | undefined;
      let stopListener: (() => void) | undefined;

      const finish = (ok: boolean, value: SessionResultPayload | Error) => {
        if (settled) return;
        settled = true;
        if (pollTimer !== undefined) {
          clearTimeout(pollTimer);
          pollTimer = undefined;
        }
        if (abortActiveCheck) {
          const abort = abortActiveCheck;
          abortActiveCheck = undefined;
          abort();
        }
        if (stopListener) {
          const stop = stopListener;
          stopListener = undefined;
          stop();
        }
        if (ok) resolve(value as SessionResultPayload);
        else reject(value);
      };

      const scheduleNextCheck = () => {
        if (settled) return;
        if (pollTimer !== undefined) {
          clearTimeout(pollTimer);
          pollTimer = undefined;
        }
        pollTimer = setTimeout(() => {
          pollTimer = undefined;
          runCheck();
        }, this.pollIntervalMs);
      };

      const sendAndAwaitHealthOk = (
        checkEnvelope: Envelope,
        timeoutMs: number,
      ): Promise<boolean> => {
        return new Promise<boolean>((resolveCheck) => {
          let done = false;
          let checkTimer: number | undefined;
          let stopCheck: (() => void) | undefined;

          function cleanupCheck() {
            if (done) return;
            done = true;
            if (checkTimer !== undefined) {
              clearTimeout(checkTimer);
              checkTimer = undefined;
            }
            if (stopCheck) {
              const stop = stopCheck;
              stopCheck = undefined;
              stop();
            }
            if (abortActiveCheck === abort) abortActiveCheck = undefined;
          }

          function complete(responded: boolean) {
            cleanupCheck();
            resolveCheck(responded);
          }

          function abort() {
            complete(false);
          }

          abortActiveCheck = abort;
          // Register the per-check listener BEFORE send so an instantaneous
          // health.ok cannot be missed.
          stopCheck = engine.on("message", (message: string) => {
            const e = parseEnvelope(message);
            if (e && e.id === checkEnvelope.id && e.type === "health.ok") {
              complete(true);
            }
          });
          checkTimer = setTimeout(() => {
            complete(false);
          }, timeoutMs);
          try {
            this.sendEnvelope(checkEnvelope);
          } catch {
            // A send failure is routed asynchronously by the bridge; let the
            // timeout (or a session.failed) decide the outcome.
          }
        });
      };

      const runCheck = () => {
        if (settled) return;
        const now = Date.now();
        if (
          !isFirstCheck &&
          lastEngineEnvelopeAt !== null &&
          now - lastEngineEnvelopeAt < this.pollIntervalMs
        ) {
          scheduleNextCheck();
          return;
        }
        const timeoutMs = isFirstCheck ? this.firstTimeoutMs : this.steadyTimeoutMs;
        isFirstCheck = false;
        const checkEnvelope = healthCheck(sessionId);
        void sendAndAwaitHealthOk(checkEnvelope, timeoutMs).then((responded) => {
          if (settled) return;
          if (!responded) {
            // The host does NOT inject a synthetic session.failed onto the
            // stream: the failure is the PlaySession.run promise rejecting.
            // Best effort, in order: tell the engine (a Unity that is merely
            // slow still tears the chart down), then free the bridge's active
            // session so the runtime is `ready` for the next play rather than
            // `busy` with a session that will never answer. Neither may throw
            // into the rejection: the watchdog's verdict is the one that counts.
            try {
              this.cancel("unknown");
            } catch {
              // The engine refused the cancel; nothing more to ask of it.
            }
            try {
              (engine as SendableEngine).clearActiveSession?.(sessionId);
            } catch {
              // An older bridge without the cleanup, or one that refused.
            }
            finish(
              false,
              new CytoidGameCoreSessionFailedException(
                "runtime_unreachable",
                "health.check watchdog: no health.ok within " + timeoutMs + " ms",
              ),
            );
            return;
          }
          scheduleNextCheck();
        });
      };

      const onMessage = (message: string) => {
        const e = parseEnvelope(message);
        if (!e) return;
        this.hooks.onInbound?.(e);
        if (e.type !== "session.result" && e.type !== "session.failed") {
          lastEngineEnvelopeAt = Date.now();
        }
        if (settled) return;
        if (e.id !== sessionId) return;
        if (e.type === "session.started") {
          // The watchdog was armed when `session.start` went out and arms
          // itself again after every check: a second timer here would run a
          // second chain of checks alongside the first.
          started = true;
          return;
        }
        if (e.type === "session.result") {
          const result = e.payload as unknown as SessionResultPayload;
          if (!started && result.outcome?.kind === "rejected") {
            const error = result.error ?? {
              code: "invalid_payload",
              message: "session.start was rejected without an error.",
            };
            finish(false, new CytoidGameCoreSessionFailedException(error.code, error.message));
            return;
          }
          finish(true, result);
          return;
        }
        if (e.type === "session.failed") {
          const payload = e.payload as { error?: GameCoreError };
          const error = payload.error ?? {
            code: "runtime_unreachable",
            message: "session failed without an error.",
          };
          finish(false, new CytoidGameCoreSessionFailedException(error.code, error.message));
          return;
        }
      };

      stopListener = engine.on("message", onMessage);
      try {
        this.sendEnvelope(envelope("session.start", launch, sessionId));
      } catch (error) {
        finish(false, error instanceof Error ? error : new Error(String(error)));
      }
      // Armed from the start itself: an unanswered `session.start` (no
      // `session.started`) is exactly the freeze the watchdog exists for.
      scheduleNextCheck();
    });
  }

  /** Sends `session.cancel` for this session; the engine answers with `session.result` cancelled. */
  cancel(reason: CancelReason = "userBack"): void {
    this.sendEnvelope(sessionCancel(this.sessionId, reason));
  }

  private sendEnvelope(e: Envelope): void {
    this.hooks.onSend?.(e);
    (this.engine as unknown as SendableEngine).send(JSON.stringify(e));
  }
}
