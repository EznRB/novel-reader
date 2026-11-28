/**
 * debug-log.ts — Global in-app debug log store
 *
 * Singleton pub/sub store that captures structured log entries from
 * audio-player, reader, TTS pipeline, and any other source.
 * Components subscribe via useDebugLog() hook.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogSource =
  | "TTS"
  | "AudioPlayer"
  | "AudioElement"
  | "Reader"
  | "Cache"
  | "Queue"
  | "App";

export interface LogEntry {
  id: number;
  ts: number;           // Date.now()
  level: LogLevel;
  source: LogSource;
  message: string;
  data?: Record<string, unknown> | string | null;
}

const MAX_ENTRIES = 600;
let _nextId = 1;

const _entries: LogEntry[] = [];
const _listeners = new Set<() => void>();

function _notify() {
  for (const fn of _listeners) fn();
}

export const debugLog = {
  /** Add a log entry */
  log(level: LogLevel, source: LogSource, message: string, data?: Record<string, unknown> | string | null) {
    const entry: LogEntry = { id: _nextId++, ts: Date.now(), level, source, message, data: data ?? null };
    _entries.push(entry);
    if (_entries.length > MAX_ENTRIES) _entries.splice(0, _entries.length - MAX_ENTRIES);
    _notify();

    // Also mirror to browser console for DevTools access
    const prefix = `[${source}]`;
    if (level === "error")      console.error(prefix, message, data ?? "");
    else if (level === "warn")  console.warn(prefix, message, data ?? "");
    else if (level === "info")  console.info(prefix, message, data ?? "");
    else                        console.debug(prefix, message, data ?? "");
  },

  debug(source: LogSource, message: string, data?: Record<string, unknown> | string | null) {
    this.log("debug", source, message, data);
  },
  info(source: LogSource, message: string, data?: Record<string, unknown> | string | null) {
    this.log("info", source, message, data);
  },
  warn(source: LogSource, message: string, data?: Record<string, unknown> | string | null) {
    this.log("warn", source, message, data);
  },
  error(source: LogSource, message: string, data?: Record<string, unknown> | string | null) {
    this.log("error", source, message, data);
  },

  /** Get a snapshot of current entries */
  getEntries(): readonly LogEntry[] {
    return _entries;
  },

  clear() {
    _entries.splice(0);
    _nextId = 1;
    _notify();
  },

  subscribe(fn: () => void): () => void {
    _listeners.add(fn);
    return () => _listeners.delete(fn);
  },
};
