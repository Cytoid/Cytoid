/**
 * Ported from the former Flutter playground's `unity_log_store.dart`: the Unity log entries
 * of every `logs.batch` envelope, de-duplicated, in chronological order, capped
 * at `maxEntries` (the oldest are dropped first).
 */
import { signal, type Accessor } from "nsh";

export type UnityLogLevel = "debug" | "info" | "warning" | "error" | "fatal";

export const UNITY_LOG_LEVELS: readonly UnityLogLevel[] = ["debug", "info", "warning", "error", "fatal"];

export interface UnityLogEntry {
  readonly level: UnityLogLevel;
  readonly message: string;
  readonly stackTrace?: string;
  /** Unix epoch milliseconds. */
  readonly timestamp: number;
  readonly sessionId?: string;
}

/** The `logs` item shape of a `logs.batch` payload (v2 § LogEntryPayload), loosely typed. */
function readLogEntry(raw: unknown): UnityLogEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const level = entry.level;
  const message = entry.message;
  const timestamp = entry.timestamp;
  if (typeof level !== "string" || !(UNITY_LOG_LEVELS as readonly string[]).includes(level)) return null;
  if (typeof message !== "string") return null;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  let out: UnityLogEntry = { level: level as UnityLogLevel, message, timestamp };
  if (typeof entry.stackTrace === "string") out = { ...out, stackTrace: entry.stackTrace };
  if (typeof entry.sessionId === "string") out = { ...out, sessionId: entry.sessionId };
  return out;
}

/** The de-duplication key of an entry (`_entryKey`). */
export function logEntryKey(entry: UnityLogEntry): string {
  return [entry.timestamp, entry.level, entry.sessionId ?? "", entry.message, entry.stackTrace ?? ""].join(
    "\u001f",
  );
}

export class UnityLogStore {
  readonly maxEntries: number;
  private readonly entriesSignal: Accessor<UnityLogEntry[]>;
  private readonly setEntries: (entries: UnityLogEntry[]) => void;
  private readonly keys = new Set<string>();

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
    const s = signal<UnityLogEntry[]>([]);
    this.entriesSignal = s;
    this.setEntries = (entries) => s.set(entries);
  }

  /** The entries, oldest first (a reactive read). */
  entries(): UnityLogEntry[] {
    return this.entriesSignal();
  }

  count(): number {
    return this.entriesSignal().length;
  }

  /** The entries, newest first (what the Logs screen shows). */
  newestFirst(): UnityLogEntry[] {
    return this.entriesSignal().slice().reverse();
  }

  /** Appends a `logs.batch` payload's `logs` (malformed entries are skipped). */
  appendBatch(payload: { logs?: unknown }): void {
    const raw = payload.logs;
    if (!Array.isArray(raw)) return;
    const parsed: UnityLogEntry[] = [];
    for (const item of raw) {
      const entry = readLogEntry(item);
      if (entry) parsed.push(entry);
    }
    this.appendEntries(parsed);
  }

  appendEntries(entries: readonly UnityLogEntry[]): void {
    const list = this.entriesSignal().slice();
    let added = false;
    for (const entry of entries) {
      const key = logEntryKey(entry);
      if (this.keys.has(key)) continue;
      this.keys.add(key);
      list.push(entry);
      added = true;
    }
    if (!added) return;
    list.sort((a, b) => a.timestamp - b.timestamp);
    while (list.length > this.maxEntries) {
      const removed = list.shift();
      if (removed) this.keys.delete(logEntryKey(removed));
    }
    this.setEntries(list);
  }

  /** Empties the store (a no-op, without notifying, when it already is). */
  clear(): void {
    if (this.entriesSignal().length === 0) return;
    this.keys.clear();
    this.setEntries([]);
  }
}
