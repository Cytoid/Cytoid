import type { UnityEngine } from "cytoid-unity-engine";
import { expect, test } from "nsh/test";
import { AppState, type GameRouteArgs } from "./app_state";
import { LEVEL_8BIT_ADVENTURER } from "./models/example_level";
import { SCHEMA, type Envelope, type SessionOutcome, type SessionResultPayload } from "./protocol";

/**
 * Lifecycle regression tests of the game handoff (`AppState.runGameSession`),
 * driven by a fake engine whose `showGameSurface` / `waitForReady` can be
 * paused and whose `send` is recorded, so the exact sequences the reviewer
 * found are reproduced deterministically:
 *
 * 1. Cancel during the handoff (materialize / show / waitForReady pending)
 *    must not start the runtime, surface the engine, or send `session.start`.
 * 2. A cancelled session's late terminal result must not touch a newer run's
 *    surface, route or promise.
 */

type Listener = (message: string) => void;

class FakeEngine {
  readonly calls = { ensureRuntimeStarted: 0, showGameSurface: 0, hideGameSurface: 0, waitForReady: 0 };
  readonly sent: Envelope[] = [];
  /** `hideGameSurface` calls and the test's own marks, in order. */
  readonly events: string[] = [];
  showGameSurfaceGate: Promise<void> | null = null;
  waitForReadyGate: Promise<void> | null = null;
  /** What `waitForReady` rejects with, if anything. */
  waitForReadyError: Error | null = null;
  mode = "mock";
  state = "ready";
  private readonly listeners = new Set<Listener>();

  getEngineMode(): string {
    return this.mode;
  }

  queryRuntimeStatus(): string {
    return JSON.stringify({ engine: this.mode, mode: this.mode, state: this.state, generation: 1 });
  }

  ensureRuntimeStarted(): void {
    this.calls.ensureRuntimeStarted++;
  }

  async showGameSurface(): Promise<void> {
    this.calls.showGameSurface++;
    if (this.showGameSurfaceGate) await this.showGameSurfaceGate;
  }

  hideGameSurface(): void {
    this.calls.hideGameSurface++;
    this.events.push("hide");
  }

  async waitForReady(): Promise<void> {
    this.calls.waitForReady++;
    if (this.waitForReadyError) throw this.waitForReadyError;
    if (this.waitForReadyGate) await this.waitForReadyGate;
  }

  send(envelopeJson: string): void {
    this.sent.push(JSON.parse(envelopeJson) as Envelope);
  }

  on(_event: string, listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Delivers an engine → host envelope to every listener (as the bridge would). */
  emit(message: string): void {
    for (const listener of [...this.listeners]) listener(message);
  }

  emitResult(id: string, outcome: SessionOutcome, extra: Partial<SessionResultPayload> = {}): void {
    const payload: SessionResultPayload = {
      sessionId: id,
      mode: "ranked",
      mods: [],
      outcome,
      flags: { usedAutoMod: false },
      telemetry: { available: false, eventsRecorded: 0, bytes: 0 },
      timestamp: 1,
      ...extra,
    };
    this.emit(JSON.stringify({ schema: SCHEMA, id, type: "session.result", payload }));
  }

  starts(): Envelope[] {
    return this.sent.filter((e) => e.type === "session.start");
  }

  cancels(): Envelope[] {
    return this.sent.filter((e) => e.type === "session.cancel");
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Lets every pending continuation of the handoff run (one macrotask each). */
async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>((r) => setTimeout(r, 0));
}

/** A state with a short cancel drain (5 ms), so cancels that nobody answers still resolve fast. */
function makeState(
  fake: FakeEngine,
  materialize?: () => string | Promise<string>,
  options: { cancelDrainMs?: number } = {},
): AppState {
  return new AppState({
    engine: fake as unknown as typeof UnityEngine,
    vfsMaterializer: { materialize: materialize ?? (() => "file:///vfs/") },
    cancelDrainMs: options.cancelDrainMs ?? 5,
  });
}

const [EASY, HARD] = LEVEL_8BIT_ADVENTURER.difficulties;
const ARGS_A: GameRouteArgs = { level: LEVEL_8BIT_ADVENTURER, difficulty: HARD };
const ARGS_B: GameRouteArgs = { level: LEVEL_8BIT_ADVENTURER, difficulty: EASY };

/** The run token of a game route (null when the route is not a game route). */
function gameToken(route: ReturnType<AppState["route"]>): number | null {
  return route.kind === "game" ? route.token : null;
}

test("cancel while materializing never starts the runtime or sends session.start", async () => {
  const fake = new FakeEngine();
  const materialize = deferred<string>();
  const state = makeState(fake, () => materialize.promise);

  const push = state.pushGame(ARGS_A);
  expect(state.route().kind).toBe("game");
  expect(state.handoff()).toEqual({ phase: "Preparing", active: true });

  await state.cancelGame();
  expect(state.route().kind).toBe("home");

  materialize.resolve("file:///vfs/");
  await flush();

  expect(fake.calls.ensureRuntimeStarted).toBe(0);
  expect(fake.calls.showGameSurface).toBe(0);
  expect(fake.calls.hideGameSurface).toBe(0);
  expect(fake.starts()).toEqual([]);
  expect(await push).toBeNull();
  expect(state.handoff().active).toBe(false);
  expect(state.route().kind).toBe("home");
});

test("cancel while waiting for readiness hides the surface once and never sends session.start", async () => {
  const fake = new FakeEngine();
  const ready = deferred<void>();
  fake.waitForReadyGate = ready.promise;
  const state = makeState(fake);

  const push = state.pushGame(ARGS_A);
  await flush();
  expect(fake.calls.showGameSurface).toBe(1);
  expect(fake.calls.waitForReady).toBe(1);
  expect(state.handoff().phase).toBe("Starting runtime");

  await state.cancelGame();
  expect(state.route().kind).toBe("home");
  expect(fake.calls.hideGameSurface).toBe(1);

  ready.resolve();
  await flush();

  expect(fake.starts()).toEqual([]);
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(await push).toBeNull();
  expect(state.route().kind).toBe("home");
});

test("cancel while showGameSurface is pending hides the surface once it resolves (no newer run)", async () => {
  const fake = new FakeEngine();
  const show = deferred<void>();
  fake.showGameSurfaceGate = show.promise;
  const state = makeState(fake);

  const push = state.pushGame(ARGS_A);
  await flush();
  expect(fake.calls.showGameSurface).toBe(1);
  expect(fake.calls.hideGameSurface).toBe(0);

  await state.cancelGame();
  expect(state.route().kind).toBe("home");
  expect(fake.calls.hideGameSurface).toBe(0);

  show.resolve();
  await flush();

  expect(fake.calls.hideGameSurface).toBe(1);
  expect(fake.starts()).toEqual([]);
  expect(fake.calls.waitForReady).toBe(0);
  expect(await push).toBeNull();
});

test("a cancelled run's late showGameSurface never hides the newer run's surface", async () => {
  const fake = new FakeEngine();
  const showA = deferred<void>();
  fake.showGameSurfaceGate = showA.promise;
  const state = makeState(fake);

  const pushA = state.pushGame(ARGS_A);
  await flush();
  await state.cancelGame();
  expect(state.route().kind).toBe("home");

  // B starts while A's show is still pending; B's own show resolves at once.
  fake.showGameSurfaceGate = null;
  const pushB = state.pushGame(ARGS_B);
  await flush();
  expect(fake.calls.showGameSurface).toBe(2);
  const routeB = state.route();
  expect(routeB.kind).toBe("game");
  const startB = fake.starts()[0];
  expect(startB.payload.level).toMatchObject({ selectedDifficulty: "easy" });

  // A's show resolves after B's: A is cancelled and must leave B's surface alone.
  showA.resolve();
  await flush();
  expect(fake.calls.hideGameSurface).toBe(0);
  expect(gameToken(state.route())).toBe(gameToken(routeB));
  expect(await pushA).toBeNull();
  expect(state.handoff().active).toBe(true);

  // B completes normally.
  fake.emitResult(startB.id, { kind: "completed" });
  await flush();
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("result");
  expect(await pushB).toBeNull();
});

test("a cancelled session's late result never touches the newer session's surface, route or promise", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake);

  // A: in flight (session.start sent, result pending).
  const pushA = state.pushGame(ARGS_A);
  await flush();
  const startA = fake.starts()[0];
  expect(startA.payload.level).toMatchObject({ selectedDifficulty: "hard" });
  expect(state.route().kind).toBe("game");
  expect(fake.calls.showGameSurface).toBe(1);

  // Cancel A before the engine answers.
  await state.cancelGame();
  expect(fake.cancels()).toEqual([
    { schema: SCHEMA, id: startA.id, type: "session.cancel", payload: { reason: "userBack" } },
  ]);
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");

  // B: a fresh session, surfaced and in flight.
  const pushB = state.pushGame(ARGS_B);
  await flush();
  const startB = fake.starts()[1];
  expect(startB).toBeDefined();
  expect(startB.id).not.toBe(startA.id);
  expect(fake.calls.showGameSurface).toBe(2);
  expect(fake.calls.hideGameSurface).toBe(1);
  const routeB = state.route();
  expect(routeB.kind).toBe("game");
  let bSettled = false;
  void pushB.then(() => {
    bSettled = true;
  });

  // A's late `cancelled` result arrives while B is live.
  fake.emitResult(startA.id, { kind: "cancelled", reason: "userBack" });
  await flush();
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(gameToken(state.route())).toBe(gameToken(routeB));
  expect(bSettled).toBe(false);
  expect(await pushA).toBeNull();
  expect(state.handoff().active).toBe(true);
  expect(state.handoff().phase).toBe("Loading chart");

  // B's own result routes cleanly to B's result screen.
  fake.emitResult(startB.id, { kind: "completed" });
  await flush();
  expect(fake.calls.hideGameSurface).toBe(2);
  const route = state.route();
  expect(route.kind).toBe("result");
  if (route.kind === "result") {
    expect(route.args.difficulty.type).toBe("easy");
    expect(route.args.result.outcome.kind).toBe("completed");
  }
  expect(await pushB).toBeNull();
  expect(state.handoff().active).toBe(false);
});

test("a late result of a cancelled calibration run never writes settings or shows a snackbar", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake);
  const calibrationCalls: SessionResultPayload[] = [];

  const push = state.pushGame({
    ...ARGS_A,
    onCalibrationResult: (result) => calibrationCalls.push(result),
  });
  await flush();
  const start = fake.starts()[0];
  await state.cancelGame();
  expect(state.route().kind).toBe("home");

  fake.emitResult(start.id, { kind: "calibration" }, { calibration: { baseNoteOffset: 0.123 } });
  await flush();

  expect(calibrationCalls).toEqual([]);
  expect(state.settings().baseNoteOffset).toBe(0);
  expect(state.snackbars()).toEqual([]);
  expect(state.route().kind).toBe("home");
  expect(await push).toBeNull();
});

test("cancel after the result route replaced the game route is a no-op", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake);

  const push = state.pushGame(ARGS_A);
  await flush();
  const start = fake.starts()[0];
  fake.emitResult(start.id, { kind: "completed" });
  await flush();
  expect(state.route().kind).toBe("result");
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(await push).toBeNull();

  await state.cancelGame();
  expect(state.route().kind).toBe("result");
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(fake.cancels()).toEqual([]);
});

// --- The bounded cancel drain (`cancelGame`) ---------------------------------
//
// `session.cancel` goes out first; then `cancelGame` waits, bounded by
// `cancelDrainMs`, for the engine's `cancelled` result, so Unity has torn the
// chart down before its surface goes away — and never hangs when it does not.

test("cancel hides the surface only after the engine's cancelled result settles", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake, undefined, { cancelDrainMs: 5_000 });

  const push = state.pushGame(ARGS_A);
  await flush();
  const startA = fake.starts()[0];
  expect(fake.calls.hideGameSurface).toBe(0);

  const cancelling = state.cancelGame();
  // Synchronously: the cancel is out, the phase is Closing, the surface is still up.
  expect(fake.cancels()).toEqual([
    { schema: SCHEMA, id: startA.id, type: "session.cancel", payload: { reason: "userBack" } },
  ]);
  expect(state.handoff().phase).toBe("Closing");
  expect(fake.calls.hideGameSurface).toBe(0);
  expect(state.route().kind).toBe("game");

  // The engine answers well within the window: the hide follows the result, not the timeout.
  fake.events.push("result");
  fake.emitResult(startA.id, { kind: "cancelled", reason: "userBack" });
  await cancelling;
  expect(fake.events).toEqual(["result", "hide"]);
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");
  expect(state.handoff().active).toBe(false);
  expect(await push).toBeNull();
  // The run's own wind-down hides nothing more.
  await flush();
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");
});

test("cancel still hides and pops after the drain when the engine never answers", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake, undefined, { cancelDrainMs: 20 });

  const push = state.pushGame(ARGS_A);
  await flush();
  const startA = fake.starts()[0];

  const beganAt = Date.now();
  await state.cancelGame();
  expect(Date.now() - beganAt).toBeGreaterThanOrEqual(15);
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");
  expect(await push).toBeNull();

  // The result that never came in time changes nothing when it does.
  fake.emitResult(startA.id, { kind: "cancelled", reason: "userBack" });
  await flush();
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");
  expect(state.handoff().active).toBe(false);
});

test("a second cancel while one is draining sends nothing and hides nothing more", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake, undefined, { cancelDrainMs: 5_000 });

  const push = state.pushGame(ARGS_A);
  await flush();
  const startA = fake.starts()[0];

  const first = state.cancelGame();
  const second = state.cancelGame();
  expect(fake.cancels().length).toBe(1);

  fake.emitResult(startA.id, { kind: "cancelled", reason: "userBack" });
  await Promise.all([first, second]);
  expect(fake.cancels().length).toBe(1);
  expect(fake.calls.hideGameSurface).toBe(1);
  expect(state.route().kind).toBe("home");
  expect(await push).toBeNull();
});

test("a newer run started during a cancel's drain keeps its surface, route and promise", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake, undefined, { cancelDrainMs: 5_000 });

  const pushA = state.pushGame(ARGS_A);
  await flush();
  const startA = fake.starts()[0];
  const cancellingA = state.cancelGame();
  expect(fake.cancels().length).toBe(1);

  // B starts while A's cancel is still draining.
  const pushB = state.pushGame(ARGS_B);
  await flush();
  const startB = fake.starts()[1];
  expect(startB).toBeDefined();
  expect(startB.id).not.toBe(startA.id);
  expect(fake.calls.showGameSurface).toBe(2);
  const routeB = state.route();
  expect(routeB.kind).toBe("game");

  // A's cancelled result lands: A winds down and answers null, touching nothing of B's.
  fake.emitResult(startA.id, { kind: "cancelled", reason: "userBack" });
  await cancellingA;
  expect(fake.calls.hideGameSurface).toBe(0);
  expect(gameToken(state.route())).toBe(gameToken(routeB));
  expect(await pushA).toBeNull();
  expect(state.handoff().active).toBe(true);

  // B completes normally.
  fake.emitResult(startB.id, { kind: "completed" });
  await flush();
  expect(fake.calls.hideGameSurface).toBe(1);
  const route = state.route();
  expect(route.kind).toBe("result");
  if (route.kind === "result") expect(route.args.result.outcome.kind).toBe("completed");
  expect(await pushB).toBeNull();
});

// --- `startRuntime` (the Logs tab's "Start Runtime") ---------------------------

test("startRuntime on the mock resumes a suspended engine and waits for ready", async () => {
  const fake = new FakeEngine();
  fake.state = "suspended";
  const state = makeState(fake);

  await state.startRuntime();

  expect(fake.calls.ensureRuntimeStarted).toBe(1);
  expect(fake.calls.showGameSurface).toBe(1);
  expect(fake.calls.waitForReady).toBe(1);
  expect(state.snackbars()).toEqual([]);
});

test("startRuntime on the mock with a ready engine waits without surfacing", async () => {
  const fake = new FakeEngine();
  fake.state = "ready";
  const state = makeState(fake);

  await state.startRuntime();

  expect(fake.calls.showGameSurface).toBe(0);
  expect(fake.calls.waitForReady).toBe(1);
  expect(state.snackbars()).toEqual([]);
});

test("startRuntime on real Unity never surfaces the engine or waits while it is starting or suspended", async () => {
  for (const stateName of ["starting", "suspended"] as const) {
    const fake = new FakeEngine();
    fake.mode = "unity";
    fake.state = stateName;
    const state = makeState(fake);

    await state.startRuntime();

    expect(fake.calls.ensureRuntimeStarted).toBe(1);
    expect(fake.calls.showGameSurface).toBe(0);
    expect(fake.calls.waitForReady).toBe(0);
    expect(state.snackbars().map((s) => s.message)).toEqual([
      "Runtime is " + stateName + " — launch a level to surface Unity.",
    ]);
  }
});

test("startRuntime on real Unity answers at once when the engine is ready or failed", async () => {
  const ready = new FakeEngine();
  ready.mode = "unity";
  ready.state = "ready";
  const readyState = makeState(ready);
  await readyState.startRuntime();
  expect(ready.calls.showGameSurface).toBe(0);
  expect(ready.calls.waitForReady).toBe(1);
  expect(readyState.snackbars()).toEqual([]);

  const failed = new FakeEngine();
  failed.mode = "unity";
  failed.state = "failed";
  failed.waitForReadyError = new Error("runtime_surface_lost: The engine surface was lost.");
  await expect(makeState(failed).startRuntime()).rejects.toThrow("runtime_surface_lost");
  expect(failed.calls.showGameSurface).toBe(0);
});

test("the Tier form lives in the app state and survives a play", async () => {
  const fake = new FakeEngine();
  const state = makeState(fake);

  state.updateTierForm({ tierId: "my-tier", stageIndex: "2", maxHealth: "500", tierMods: ["fast"] });
  expect(state.tierForm()).toMatchObject({ tierId: "my-tier", stageIndex: "2", maxHealth: "500", tierMods: ["fast"] });
  // Untouched fields keep their defaults.
  expect(state.tierForm()).toMatchObject({ stageCount: "3", initialHealth: "700", initialCombo: "0" });

  const push = state.pushGame(ARGS_A);
  await flush();
  expect(state.route().kind).toBe("game");
  fake.emitResult(fake.starts()[0].id, { kind: "completed" });
  await flush();
  expect(state.route().kind).toBe("result");
  expect(await push).toBeNull();

  state.popResult();
  expect(state.route().kind).toBe("home");
  expect(state.tierForm()).toMatchObject({ tierId: "my-tier", stageIndex: "2", maxHealth: "500", tierMods: ["fast"] });
});
