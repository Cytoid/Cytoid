import type { UnityEngine } from "cytoid-unity-engine";
import { expect, test } from "nsh/test";
import {
  CytoidGameCoreSessionFailedException,
  PlaySession,
  VALID_LAUNCH,
  type Envelope,
  type SessionResultPayload,
} from "./protocol";

/**
 * The host-side `health.check` watchdog of `PlaySession.run`, on a fake engine
 * with the intervals shrunk to milliseconds so every case settles in well
 * under a second, deterministically: the engine either answers or it does
 * not, and the timers always fire.
 */

type Listener = (message: string) => void;

class FakeEngine {
  readonly sent: Envelope[] = [];
  /** What happened, in order (`send:<type>`, `clear`), for ordering checks. */
  readonly log: string[] = [];
  /** Answers every `health.check` with a `health.ok` at once. */
  autoAnswerHealth = false;
  /** `session.cancel` makes `send` throw (a bridge that refuses it). */
  refuseCancel = false;
  private readonly listeners = new Set<Listener>();

  send(envelopeJson: string): void {
    const e = JSON.parse(envelopeJson) as Envelope;
    this.sent.push(e);
    this.log.push("send:" + e.type);
    if (this.refuseCancel && e.type === "session.cancel") {
      throw new Error("bridge refused the cancel");
    }
    if (this.autoAnswerHealth && e.type === "health.check") {
      this.emit(JSON.stringify({ schema: "cytoid.game-core.v2", id: e.id, type: "health.ok", payload: { engine: "fake", generation: 1, state: "busy" } }));
    }
  }

  on(_event: string, listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clearActiveSession(sessionId: string): void {
    this.cleared.push(sessionId);
    this.log.push("clear");
  }

  readonly cleared: string[] = [];

  emit(message: string): void {
    for (const listener of [...this.listeners]) listener(message);
  }

  emitEnvelope(id: string, type: string, payload: Record<string, unknown>): void {
    this.emit(JSON.stringify({ schema: "cytoid.game-core.v2", id, type, payload }));
  }

  of(type: string): Envelope[] {
    return this.sent.filter((e) => e.type === type);
  }
}

/** The watchdog polling every 10 ms, the first check giving up after 20 ms. */
const FAST = { pollIntervalMs: 10, firstTimeoutMs: 20, steadyTimeoutMs: 20 };

function asEngine(fake: object): typeof UnityEngine {
  return fake as unknown as typeof UnityEngine;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("an unanswered session.start trips the watchdog and rejects with runtime_unreachable", async () => {
  const fake = new FakeEngine();
  const session = new PlaySession(asEngine(fake), FAST);
  const startedAt = Date.now();

  const rejection = await session.run(VALID_LAUNCH).then(
    () => null,
    (error: unknown) => error,
  );

  // The watchdog was armed by the start itself: no `session.started` ever came.
  expect(rejection instanceof CytoidGameCoreSessionFailedException).toBe(true);
  const exception = rejection as CytoidGameCoreSessionFailedException;
  expect(exception.code).toBe("runtime_unreachable");
  expect(exception.message).toContain("health.check watchdog: no health.ok within 20 ms");
  const checks = fake.of("health.check");
  expect(checks.length).toBe(1);
  expect(checks[0].payload.activeSessionId).toBe(session.sessionId);
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(10 + 20);
});

test("the watchdog timeout cancels the session and clears the bridge's active session before rejecting", async () => {
  const fake = new FakeEngine();
  const session = new PlaySession(asEngine(fake), FAST);

  const rejection = await session.run(VALID_LAUNCH).then(
    () => null,
    (error: unknown) => {
      fake.log.push("reject");
      return error;
    },
  );

  const cancels = fake.of("session.cancel");
  expect(cancels).toEqual([
    {
      schema: "cytoid.game-core.v2",
      id: session.sessionId,
      type: "session.cancel",
      payload: { reason: "unknown" },
    },
  ]);
  expect(fake.cleared).toEqual([session.sessionId]);
  // Best effort, in order: the engine first, then the bridge, then the verdict.
  expect(fake.log).toEqual(["send:session.start", "send:health.check", "send:session.cancel", "clear", "reject"]);
  expect((rejection as CytoidGameCoreSessionFailedException).code).toBe("runtime_unreachable");
});

test("a bridge that refuses the cancel, or lacks clearActiveSession, still gets the watchdog's verdict", async () => {
  // Refuses the cancel, has the cleanup.
  const refusing = new FakeEngine();
  refusing.refuseCancel = true;
  const sessionA = new PlaySession(asEngine(refusing), FAST);
  const first = await sessionA.run(VALID_LAUNCH).then(
    () => null,
    (error: unknown) => error,
  );
  expect((first as CytoidGameCoreSessionFailedException).code).toBe("runtime_unreachable");
  expect(refusing.cleared).toEqual([sessionA.sessionId]);

  // An older bridge: no `clearActiveSession` at all, and a cancel that throws.
  const sent: Envelope[] = [];
  const listeners = new Set<Listener>();
  const older = {
    send(json: string) {
      const e = JSON.parse(json) as Envelope;
      sent.push(e);
      if (e.type === "session.cancel") throw new Error("not supported");
    },
    on(_event: string, listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const second = await new PlaySession(asEngine(older), FAST).run(VALID_LAUNCH).then(
    () => null,
    (error: unknown) => error,
  );
  expect(second instanceof CytoidGameCoreSessionFailedException).toBe(true);
  expect((second as CytoidGameCoreSessionFailedException).code).toBe("runtime_unreachable");
  expect(sent.map((e) => e.type)).toEqual(["session.start", "health.check", "session.cancel"]);
});

test("a session that completes leaves no watchdog behind", async () => {
  const fake = new FakeEngine();
  const run = new PlaySession(asEngine(fake), FAST).run(VALID_LAUNCH);
  const start = fake.of("session.start")[0];
  fake.emitEnvelope(start.id, "session.started", { sessionId: start.id, mode: "ranked", generation: 1 });
  fake.emitEnvelope(start.id, "session.result", {
    sessionId: start.id,
    mode: "ranked",
    mods: [],
    outcome: { kind: "completed" },
    flags: { usedAutoMod: false },
    telemetry: { available: false, eventsRecorded: 0, bytes: 0 },
    timestamp: 1,
  });
  const result = (await run) as SessionResultPayload;
  expect(result.outcome.kind).toBe("completed");
  // Long enough for a leaked timer to have polled several times.
  await sleep(60);
  expect(fake.of("health.check")).toEqual([]);
});

test("session.started after the start does not arm a second chain of checks", async () => {
  const fake = new FakeEngine();
  fake.autoAnswerHealth = true;
  const run = new PlaySession(asEngine(fake), FAST).run(VALID_LAUNCH);
  const start = fake.of("session.start")[0];
  // After the first check fired: the chain armed at the start is running.
  await sleep(15);
  fake.emitEnvelope(start.id, "session.started", { sessionId: start.id, mode: "ranked", generation: 1 });
  await sleep(50);
  fake.emitEnvelope(start.id, "session.result", {
    sessionId: start.id,
    mode: "ranked",
    mods: [],
    outcome: { kind: "completed" },
    flags: { usedAutoMod: false },
    telemetry: { available: false, eventsRecorded: 0, bytes: 0 },
    timestamp: 1,
  });
  expect(((await run) as SessionResultPayload).outcome.kind).toBe("completed");
  // One chain polls every 10 ms: at most 7 checks in the ~65 ms of the session.
  // A second chain from `session.started` would have made it 10 or more.
  const checks = fake.of("health.check").length;
  expect(checks).toBeGreaterThanOrEqual(2);
  expect(checks).toBeLessThanOrEqual(7);
});
