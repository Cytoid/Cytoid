import { expect, test } from "nsh/test";
import { UnityLogStore, logEntryKey, type UnityLogEntry, type UnityLogLevel } from "./unity_log_store";

function entry(overrides: Partial<UnityLogEntry> = {}): UnityLogEntry {
  return {
    level: "info",
    message: "hello",
    timestamp: 100,
    ...overrides,
  };
}

test("appendBatch stores entries chronologically and newestFirst reverses them", () => {
  const store = new UnityLogStore(500);
  expect(store.count()).toBe(0);
  const second = entry({ timestamp: 200, message: "second" });
  const first = entry({ timestamp: 100, message: "first" });
  store.appendBatch({ logs: [second, first] });
  expect(store.count()).toBe(2);
  expect(store.entries()).toEqual([first, second]);
  expect(store.newestFirst()).toEqual([second, first]);
});

test("entries with the same de-duplication key are kept once", () => {
  const store = new UnityLogStore(500);
  const e = entry({ timestamp: 100, level: "warning", sessionId: "s1", message: "dup", stackTrace: "st" });
  store.appendBatch({ logs: [e, { ...e }] });
  expect(store.count()).toBe(1);
  store.appendBatch({ logs: [{ ...e, timestamp: 101 }] });
  expect(store.count()).toBe(2);
});

test("malformed entries and payloads are skipped", () => {
  const store = new UnityLogStore(500);
  const valid = entry({ timestamp: 100, message: "good" });
  store.appendBatch({
    logs: [
      valid,
      { level: "info", timestamp: 1 },
      { level: "verbose", message: "bad level", timestamp: 2 },
      { level: "info", message: "bad timestamp", timestamp: "3" },
      "not an object",
      null,
      [1, 2],
    ],
  });
  expect(store.count()).toBe(1);
  expect(store.entries()).toEqual([valid]);
  store.appendBatch({ logs: "not an array" });
  store.appendBatch({});
  expect(store.count()).toBe(1);
});

test("entries are sorted by timestamp across batches", () => {
  const store = new UnityLogStore(500);
  store.appendBatch({
    logs: [entry({ timestamp: 300, message: "c" }), entry({ timestamp: 100, message: "a" })],
  });
  store.appendBatch({ logs: [entry({ timestamp: 200, message: "b" })] });
  expect(store.entries().map((e) => e.timestamp)).toEqual([100, 200, 300]);
});

test("the cap drops the oldest entries and frees their keys", () => {
  const store = new UnityLogStore(3);
  store.appendBatch({
    logs: [1, 2, 3, 4, 5].map((timestamp) => entry({ timestamp, message: "m" + timestamp })),
  });
  expect(store.count()).toBe(3);
  expect(store.entries().map((e) => e.timestamp)).toEqual([3, 4, 5]);

  // The dropped oldest entry's key was freed: with room under the cap it is added again.
  expect(store.entries().map((e) => e.timestamp)).toEqual([3, 4, 5]);
  (store as unknown as { maxEntries: number }).maxEntries = 5;
  store.appendBatch({ logs: [entry({ timestamp: 1, message: "m1" })] });
  expect(store.count()).toBe(4);
  expect(store.entries().map((e) => e.timestamp)).toEqual([1, 3, 4, 5]);
});

test("clear empties the store and frees previously seen keys", () => {
  const store = new UnityLogStore(500);
  store.clear();
  expect(store.count()).toBe(0);

  const e = entry({ timestamp: 100, message: "seen" });
  store.appendBatch({ logs: [e] });
  expect(store.count()).toBe(1);
  store.clear();
  expect(store.count()).toBe(0);
  expect(store.entries()).toEqual([]);
  store.clear();
  expect(store.count()).toBe(0);

  store.appendBatch({ logs: [e] });
  expect(store.count()).toBe(1);
  expect(store.entries()).toEqual([e]);
});

test("logEntryKey joins the five fields with an ASCII unit separator", () => {
  expect(
    logEntryKey({
      timestamp: 123,
      level: "error" as UnityLogLevel,
      sessionId: "s1",
      message: "boom",
      stackTrace: "stack",
    }),
  ).toBe("123\u001ferror\u001fs1\u001fboom\u001fstack");
  expect(logEntryKey({ timestamp: 123, level: "info", message: "plain" })).toBe(
    "123\u001finfo\u001f\u001fplain\u001f",
  );
});
