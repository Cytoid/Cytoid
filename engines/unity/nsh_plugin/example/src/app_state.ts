/**
 * The playground's application state: the shared reactive store (settings,
 * mods, route, snackbars, engine status, the Unity log store) and the game
 * handoff orchestration of `screens/game_session_screen.dart`.
 *
 * Routes mirror the Flutter `Navigator`: `home` (the 5 destinations),
 * `game` (one play session; `pushGame` resolves with the `session.result` the
 * game route pops with, or `null`) and `result` (replaces `game`).
 */
import { signal } from "nsh";
import { BackHandler } from "nsh/mobile";
import { UnityEngine } from "cytoid-unity-engine";
import {
  healthCheck,
  parseEnvelope,
  PlaySession,
  type RuntimeStatus,
  type SessionResultPayload,
} from "./protocol";
import {
  buildLaunchPayload,
  defaultVfsMaterializer,
  PLAYABLE_LEVELS,
  type ExampleDifficulty,
  type ExampleLevel,
  type LaunchPayloadOptions,
  type LevelVfsMaterializer,
} from "./models/example_level";
import { NO_MODS, type ExampleMods, type GameMod } from "./models/example_mods";
import { copySettings, initialSettings, type ExampleSettings, type SettingsPatch } from "./models/example_settings";
import { UnityLogStore } from "./unity_log_store";

export interface GameRouteArgs {
  readonly level: ExampleLevel;
  readonly difficulty: ExampleDifficulty;
  /** The session's mods and/or tier inputs (neither: `ranked`, no mods). */
  readonly options?: LaunchPayloadOptions;
  readonly onCalibrationResult?: (result: SessionResultPayload) => void;
}

export interface ResultRouteArgs {
  readonly level: ExampleLevel;
  readonly difficulty: ExampleDifficulty;
  readonly result: SessionResultPayload;
}

export type Route =
  | { readonly kind: "home" }
  | { readonly kind: "game"; readonly token: number; readonly args: GameRouteArgs }
  | { readonly kind: "result"; readonly args: ResultRouteArgs };

/**
 * One game handoff (`pushGame` → `runGameSession`): everything a run owns, so a
 * cancelled or superseded run can never act on a newer one's route, surface or
 * promise. `cancelled` is set by `cancelGame` and re-checked after every await.
 */
export interface GameRun {
  readonly token: number;
  readonly args: GameRouteArgs;
  cancelled: boolean;
  /** This run called `showGameSurface()` to completion and nobody hid it on its behalf yet. */
  surfaceShown: boolean;
  session: PlaySession | null;
  settled: boolean;
  resolve: (result: SessionResultPayload | null) => void;
  /** Resolves once the run's session settled (a result or a failure), or the run ended without one. */
  readonly terminal: Promise<void>;
  /** What `runGameSession` calls then. */
  readonly settleTerminal: () => void;
}

/**
 * The Tier screen's form. It lives in the app state, not the screen: a play
 * unmounts `Home` (the game and result routes replace it), and the user's
 * inputs must still be there when they come back to tweak the next stage.
 */
export interface TierFormState {
  readonly levelIndex: number;
  readonly difficultyIndex: number;
  readonly tierId: string;
  readonly stageIndex: string;
  readonly stageCount: string;
  readonly maxHealth: string;
  readonly initialHealth: string;
  readonly initialCombo: string;
  readonly introLabel: string;
  readonly tierMods: readonly GameMod[];
}

export function initialTierForm(): TierFormState {
  return {
    levelIndex: 0,
    difficultyIndex: PLAYABLE_LEVELS[0].difficulties.length - 1,
    tierId: "example-tier",
    stageIndex: "0",
    stageCount: "3",
    maxHealth: "1000",
    initialHealth: "700",
    initialCombo: "0",
    introLabel: "",
    tierMods: [],
  };
}

export interface SnackbarEntry {
  readonly id: string;
  readonly message: string;
  /** Milliseconds; the host defaults to its short (4 s) duration. */
  readonly duration?: number;
}

/** The handoff status the game screen shows (`_HandoffStatus`). */
export type GameHandoffPhase = "Preparing" | "Starting runtime" | "Loading chart" | "Closing";

export interface GameHandoffState {
  readonly phase: GameHandoffPhase;
  /** False once the route is leaving (a result, a calibration, a cancel). */
  readonly active: boolean;
}

export const OUTCOME_COMPLETED = "completed";
export const OUTCOME_TIER_RETRY = "tierRetry";
export const OUTCOME_CALIBRATION = "calibration";
export const OUTCOME_REJECTED = "rejected";

/** Flutter's `PlaySession.run(readyTimeout: 20 s)` and the watchdog defaults. */
const READY_TIMEOUT_MS = 20_000;
const WATCHDOG = { pollIntervalMs: 10_000, firstTimeoutMs: 30_000, steadyTimeoutMs: 10_000 };

/** How long `cancelGame` waits for the engine's `cancelled` result before hiding its surface. */
const DEFAULT_CANCEL_DRAIN_MS = 500;

export interface AppStateOptions {
  readonly engine?: typeof UnityEngine;
  readonly vfsMaterializer?: LevelVfsMaterializer;
  /** `cancelGame`'s bounded wait for the `cancelled` result (500 ms; tests make it short or long on purpose). */
  readonly cancelDrainMs?: number;
}

export function isCalibrationResult(result: SessionResultPayload): boolean {
  return result.outcome?.kind === OUTCOME_CALIBRATION;
}

export function isTierRetryResult(result: SessionResultPayload): boolean {
  return result.outcome?.kind === OUTCOME_TIER_RETRY;
}

export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message?: unknown }).message ?? error);
  }
  return String(error);
}

/**
 * `GameSessionScreen._errorResult`: a failed handoff (a materialization error,
 * a rejected `session.start`, `session.failed`) as a synthetic rejected result.
 */
export function errorResult(error: unknown, payload: { mode?: string; mods?: string[] } | null): SessionResultPayload {
  return {
    sessionId: "example-error-" + Date.now(),
    mode: payload?.mode ?? "ranked",
    mods: payload?.mods ?? [],
    outcome: { kind: OUTCOME_REJECTED },
    flags: { usedAutoMod: false },
    telemetry: { available: false, eventsRecorded: 0, bytes: 0 },
    timestamp: Date.now(),
    error: { code: "example_session_error", message: errorText(error) },
  };
}

let snackbarSeq = 0;
let runTokenSeq = 0;

export class AppState {
  readonly engine: typeof UnityEngine;
  readonly logStore = new UnityLogStore(500);

  private readonly settingsSignal = signal<ExampleSettings>(initialSettings());
  private readonly modsSignal = signal<ExampleMods>(NO_MODS);
  private readonly routeSignal = signal<Route>({ kind: "home" });
  private readonly snackbarSignal = signal<SnackbarEntry[]>([]);
  private readonly statusSignal = signal<RuntimeStatus | null>(readStatus(UnityEngine));
  private readonly handoffSignal = signal<GameHandoffState>({ phase: "Preparing", active: false });
  private readonly destinationSignal = signal<string>("play");
  private readonly tierFormSignal = signal<TierFormState>(initialTierForm());

  /** The run that owns the game route and the engine surface, if any. */
  private currentRun: GameRun | null = null;
  private vfsMaterializer: LevelVfsMaterializer = defaultVfsMaterializer;
  private lastExitBackPressedAt: number | null = null;
  private readonly cancelDrainMs: number;

  /** `engine`, `vfsMaterializer` and `cancelDrainMs` are injectable so the handoff is unit-testable with fakes. */
  constructor(options: AppStateOptions = {}) {
    this.engine = options.engine ?? UnityEngine;
    if (options.vfsMaterializer) this.vfsMaterializer = options.vfsMaterializer;
    this.cancelDrainMs = options.cancelDrainMs ?? DEFAULT_CANCEL_DRAIN_MS;
    this.statusSignal.set(readStatus(this.engine));
  }

  settings(): ExampleSettings {
    return this.settingsSignal();
  }

  updateSettings(patch: SettingsPatch): void {
    this.settingsSignal.set(copySettings(this.settingsSignal(), patch));
  }

  mods(): ExampleMods {
    return this.modsSignal();
  }

  setMods(mods: ExampleMods): void {
    this.modsSignal.set(mods);
  }

  route(): Route {
    return this.routeSignal();
  }

  snackbars(): SnackbarEntry[] {
    return this.snackbarSignal();
  }

  status(): RuntimeStatus | null {
    return this.statusSignal();
  }

  handoff(): GameHandoffState {
    return this.handoffSignal();
  }

  /** The selected home destination id (`play`, `tier`, `mods`, `settings`, `logs`). */
  destination(): string {
    return this.destinationSignal();
  }

  setDestination(id: string): void {
    this.destinationSignal.set(id);
  }

  /** The Tier screen's form values (kept across plays; see [`TierFormState`]). */
  tierForm(): TierFormState {
    return this.tierFormSignal();
  }

  updateTierForm(patch: Partial<TierFormState>): void {
    this.tierFormSignal.set({ ...this.tierFormSignal(), ...patch });
  }

  /** Swaps the VFS materializer (tests; the default copies the bundled directory). */
  setVfsMaterializer(materializer: LevelVfsMaterializer): void {
    this.vfsMaterializer = materializer;
  }

  engineMode(): string {
    try {
      return this.engine.getEngineMode();
    } catch {
      return "unknown";
    }
  }

  refreshStatus(): void {
    this.statusSignal.set(readStatus(this.engine));
  }

  // --- Snackbars -----------------------------------------------------------

  showSnackbar(message: string, duration?: number): void {
    const entry: SnackbarEntry = { id: "sb-" + ++snackbarSeq, message, duration };
    this.snackbarSignal.update((queue) => [...queue, entry]);
  }

  dismissSnackbar(id: string): void {
    this.snackbarSignal.update((queue) => queue.filter((entry) => entry.id !== id));
  }

  // --- Routing ----------------------------------------------------------------

  /** Pushes the game route; resolves as the Flutter `Navigator.pushNamed` would. */
  pushGame(args: GameRouteArgs): Promise<SessionResultPayload | null> {
    let settleTerminal = () => {};
    const terminal = new Promise<void>((resolve) => {
      settleTerminal = resolve;
    });
    const run: GameRun = {
      token: ++runTokenSeq,
      args,
      cancelled: false,
      surfaceShown: false,
      session: null,
      settled: false,
      resolve: () => {},
      terminal,
      settleTerminal,
    };
    const promise = new Promise<SessionResultPayload | null>((resolve) => {
      run.resolve = resolve;
    });
    this.currentRun = run;
    this.handoffSignal.set({ phase: "Preparing", active: true });
    this.routeSignal.set({ kind: "game", token: run.token, args });
    void this.runGameSession(run);
    return promise;
  }

  /** Whether `run` still owns the game route. */
  private ownsGameRoute(run: GameRun): boolean {
    const route = this.routeSignal();
    return route.kind === "game" && route.token === run.token;
  }

  /** Resolves `run`'s own `pushGame` promise, once. */
  private resolveRun(run: GameRun, result: SessionResultPayload | null): void {
    if (run.settled) return;
    run.settled = true;
    run.resolve(result);
  }

  /** Drops `run`'s ownership of the route and the surface (no engine calls). */
  private releaseRun(run: GameRun): void {
    run.session = null;
    if (this.currentRun === run) this.currentRun = null;
  }

  /**
   * Hides the engine surface on `run`'s behalf. Only while no newer run exists:
   * a newer run's own `showGameSurface()` may already be in flight, and a hide
   * now would land after it.
   */
  private hideSurfaceFor(run: GameRun): void {
    if (!run.surfaceShown) return;
    if (this.currentRun !== null && this.currentRun !== run) return;
    run.surfaceShown = false;
    this.engine.hideGameSurface();
  }

  /** Pops `run`'s game route with `result` (what its push resolves with); a no-op once the route moved on. */
  private popGame(run: GameRun, result: SessionResultPayload | null): void {
    if (!this.ownsGameRoute(run)) return;
    this.handoffSignal.set({ phase: "Closing", active: false });
    this.routeSignal.set({ kind: "home" });
    this.releaseRun(run);
    this.resolveRun(run, result);
  }

  /** `pushReplacementNamed(result)`: `run`'s game route becomes the result route (its push resolves with `null`). */
  private replaceGameWithResult(run: GameRun, args: ResultRouteArgs): void {
    if (!this.ownsGameRoute(run)) return;
    this.handoffSignal.set({ phase: "Loading chart", active: false });
    this.routeSignal.set({ kind: "result", args });
    this.releaseRun(run);
    this.resolveRun(run, null);
  }

  /** The result screen's close / "Back to songs". */
  popResult(): void {
    if (this.routeSignal().kind !== "result") return;
    this.routeSignal.set({ kind: "home" });
  }

  // --- Engine lifecycle -------------------------------------------------------

  async startRuntime(): Promise<void> {
    this.engine.ensureRuntimeStarted();
    this.refreshStatus();
    if (this.engineMode() === "mock") {
      // nsh 0.10.1's mock resumes a suspended engine on showGameSurface(); never
      // surface the engine otherwise (on Android that brings the Unity Activity up).
      if (readStatus(this.engine)?.state === "suspended") {
        await this.engine.showGameSurface();
        this.refreshStatus();
      }
      await this.engine.waitForReady(5_000);
      this.refreshStatus();
      return;
    }
    // Real Unity: the surface comes up with a play (`runGameSession` calls
    // `showGameSurface()`), never from the Logs tab — an engine surfaced here
    // would sit empty in the foreground. And a runtime that is still starting
    // or suspended answers no `waitForReady`, so the 5 s wait would only hang
    // the button: report, and let the next play surface it.
    const state = readStatus(this.engine)?.state;
    if (state === "ready" || state === "failed") {
      // Answers at once: the engine is up, or its error is what to show.
      await this.engine.waitForReady(5_000);
      this.refreshStatus();
      return;
    }
    this.showSnackbar("Runtime is " + (state ?? "unavailable") + " — launch a level to surface Unity.");
  }

  sendHealthCheck(): void {
    const e = healthCheck(this.statusSignal()?.activeSessionId ?? null);
    this.engine.send(JSON.stringify(e));
    this.refreshStatus();
  }

  /**
   * Every engine → host envelope of this app run (the listener is registered
   * before mount so the pre-listener buffer replays): feeds the log store and
   * the runtime status.
   */
  handleEngineMessage = (message: string): void => {
    const e = parseEnvelope(message);
    if (!e) return;
    if (e.type === "logs.batch") {
      this.logStore.appendBatch(e.payload);
    }
    this.refreshStatus();
  };

  /** `app.dart`: `ensureRuntimeStarted()` at startup, errors ignored. */
  bootstrapEngine(): void {
    try {
      this.engine.ensureRuntimeStarted();
      this.refreshStatus();
    } catch {
      // Best effort, like `catchError((_) {})`.
    }
  }

  // --- Back button (`_handleRootBack`, `PopScope`) ---------------------------

  /** Returns whether the press was consumed (the system should not pop or exit). */
  handleBackPress(): boolean {
    const route = this.routeSignal();
    if (route.kind === "game") {
      void this.cancelGame();
      return true;
    }
    if (route.kind === "result") {
      this.popResult();
      return true;
    }
    const now = Date.now();
    const shouldExit =
      this.lastExitBackPressedAt !== null && now - this.lastExitBackPressedAt < 2_000;
    this.lastExitBackPressedAt = now;
    if (shouldExit) {
      this.exitApp();
      return true;
    }
    this.showSnackbar("Press back again to exit", 2_000);
    return true;
  }

  private exitApp(): void {
    // The Flutter app asks its host to `moveTaskToBack`; nsh's BackHandler leaves the app.
    try {
      BackHandler.exitApp();
    } catch {
      // Desktop hosts have no back button; nothing to leave.
    }
  }

  // --- Calibration (`_handleCalibrationResult`) ---------------------------------

  handleCalibrationResult(result: SessionResultPayload): void {
    const baseOffset = result.calibration?.baseNoteOffset;
    const levelOffset = result.calibration?.levelNoteOffset;
    let message: string | null = null;
    if (typeof baseOffset === "number") {
      this.updateSettings({ baseNoteOffset: baseOffset });
      message = "Global calibration set to " + baseOffset.toFixed(3) + " s";
    } else if (typeof levelOffset === "number") {
      this.updateSettings({ levelNoteOffset: levelOffset });
      message = "Level offset set to " + levelOffset.toFixed(2) + " s";
    }
    if (message !== null) this.showSnackbar(message);
  }

  // --- The game handoff (`GameSessionScreen._startSession`) ---------------------

  private async runGameSession(run: GameRun): Promise<void> {
    const args = run.args;
    let payload: ReturnType<typeof buildLaunchPayload> | null = null;
    let result: SessionResultPayload | null = null;
    try {
      const vfsUri = await this.vfsMaterializer.materialize(args.level);
      // Cancelled (or superseded) while materializing: nothing was started, nothing to undo.
      if (run.cancelled || this.currentRun !== run) return;
      payload = buildLaunchPayload(args.level, args.difficulty, this.settings(), vfsUri, args.options);
      this.setPhase(run, "Starting runtime");
      this.engine.ensureRuntimeStarted();
      await this.engine.showGameSurface();
      run.surfaceShown = true;
      this.refreshStatus();
      if (run.cancelled) {
        this.hideSurfaceFor(run);
        return;
      }
      await this.engine.waitForReady(READY_TIMEOUT_MS);
      this.refreshStatus();
      if (run.cancelled) {
        this.hideSurfaceFor(run);
        return;
      }
      this.setPhase(run, "Loading chart");
      const session = new PlaySession(this.engine, WATCHDOG, {
        onSend: () => this.refreshStatus(),
        onInbound: () => this.refreshStatus(),
      });
      run.session = session;
      result = await session.run(payload);
    } catch (error) {
      result = errorResult(error, payload);
    } finally {
      // Only this run's own surface, and only while no newer run owns the engine.
      this.hideSurfaceFor(run);
      run.session = null;
      this.refreshStatus();
      // The session is over (or there never was one): a `cancelGame` waiting
      // on it for the engine's `cancelled` result stops waiting now.
      run.settleTerminal();
    }
    // A cancelled or superseded run never navigates, never writes calibration
    // settings, and never disturbs the newer run's route, surface or promise.
    if (run.cancelled || this.currentRun !== run) return;
    if (isCalibrationResult(result)) {
      args.onCalibrationResult?.(result);
      this.popGame(run, null);
      return;
    }
    if (isTierRetryResult(result)) {
      this.popGame(run, result);
      return;
    }
    this.replaceGameWithResult(run, { level: args.level, difficulty: args.difficulty, result });
  }

  /** The handoff phase of `run`, only while it still owns the route. */
  private setPhase(run: GameRun, phase: GameHandoffPhase): void {
    if (!this.ownsGameRoute(run)) return;
    this.handoffSignal.update((s) => ({ ...s, phase }));
  }

  /**
   * `GameSessionScreen._cancelAndPop`: marks the current run cancelled, sends
   * `session.cancel` (`userBack`) if its session exists, waits — bounded by
   * `cancelDrainMs` — for the engine's `cancelled` result so Unity has torn
   * the chart down before its surface goes away, hides the surface, and pops
   * the route. The run's own `runGameSession` then winds down without
   * touching anything: a late terminal result of that session is ignored.
   * Idempotent: a second press while one cancel is draining does nothing.
   */
  async cancelGame(): Promise<void> {
    const route = this.routeSignal();
    if (route.kind !== "game") return;
    const run = this.currentRun;
    if (run === null || run.token !== route.token) {
      // A game route without an owning run cannot happen; it simply pops.
      this.handoffSignal.set({ phase: "Closing", active: false });
      this.routeSignal.set({ kind: "home" });
      return;
    }
    if (run.cancelled) return;
    run.cancelled = true;
    this.setPhase(run, "Closing");
    const session = run.session;
    if (session) {
      try {
        session.cancel("userBack");
      } catch (error) {
        // The bridge refused: the route still closes.
        console.warn("[GameSession] session.cancel failed: " + errorText(error));
      }
      await Promise.race([run.terminal, sleep(this.cancelDrainMs)]);
    }
    this.hideSurfaceFor(run);
    this.refreshStatus();
    // Pops only the route this cancellation was for (a no-op once it moved on).
    this.popGame(run, null);
    // A newer run took the route during the drain: this run's push still answers.
    if (!run.settled) {
      this.releaseRun(run);
      this.resolveRun(run, null);
    }
  }
}

function readStatus(engine: typeof UnityEngine): RuntimeStatus | null {
  try {
    return JSON.parse(engine.queryRuntimeStatus()) as RuntimeStatus;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The app's single state: every screen reads and writes this one. */
export const app = new AppState();
