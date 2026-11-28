/**
 * DebugPanel — In-app log viewer for diagnosing narration issues
 *
 * Shows real-time structured logs from TTS pipeline, audio element,
 * reader, and cache. Filterable by level and source. Exportable.
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Trash2, Copy, Check, ChevronDown, ChevronRight, Bug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { debugLog, type LogEntry, type LogLevel, type LogSource } from "@/lib/debug-log";

/* ── Level styling ── */
const LEVEL_COLORS: Record<LogLevel, string> = {
  debug: "text-zinc-500",
  info:  "text-sky-400",
  warn:  "text-amber-400",
  error: "text-red-400",
};
const LEVEL_BG: Record<LogLevel, string> = {
  debug: "",
  info:  "",
  warn:  "bg-amber-950/20",
  error: "bg-red-950/30",
};
const LEVEL_BADGE: Record<LogLevel, string> = {
  debug: "bg-zinc-800 text-zinc-400",
  info:  "bg-sky-900/60 text-sky-300",
  warn:  "bg-amber-900/60 text-amber-300",
  error: "bg-red-900/60 text-red-300",
};

const SOURCE_COLORS: Record<LogSource, string> = {
  TTS:          "text-violet-400",
  AudioPlayer:  "text-blue-400",
  AudioElement: "text-cyan-400",
  Reader:       "text-green-400",
  Cache:        "text-teal-400",
  Queue:        "text-orange-400",
  App:          "text-zinc-400",
};

const ALL_LEVELS: LogLevel[]  = ["error", "warn", "info", "debug"];
const ALL_SOURCES: LogSource[] = ["TTS", "AudioPlayer", "AudioElement", "Reader", "Cache", "Queue", "App"];

function fmt(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

/* ── Single log entry row ── */
function LogRow({ entry }: { entry: LogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const hasData = entry.data !== null && entry.data !== undefined && entry.data !== "";

  return (
    <div className={`font-mono text-[11px] border-b border-zinc-800/60 ${LEVEL_BG[entry.level]}`}>
      <div
        className={`flex items-start gap-2 px-3 py-1.5 ${hasData ? "cursor-pointer hover:bg-zinc-800/30" : ""}`}
        onClick={() => hasData && setExpanded((v) => !v)}
      >
        {/* Expand toggle */}
        <span className="shrink-0 mt-0.5 w-3 text-zinc-600">
          {hasData ? (expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />) : null}
        </span>

        {/* Timestamp */}
        <span className="shrink-0 text-zinc-600 tabular-nums w-[88px]">{fmt(entry.ts)}</span>

        {/* Level badge */}
        <span className={`shrink-0 px-1 rounded text-[9px] font-bold uppercase tracking-wide ${LEVEL_BADGE[entry.level]}`}>
          {entry.level}
        </span>

        {/* Source */}
        <span className={`shrink-0 w-24 truncate font-semibold ${SOURCE_COLORS[entry.source]}`}>
          {entry.source}
        </span>

        {/* Message */}
        <span className={`flex-1 min-w-0 break-words leading-relaxed ${LEVEL_COLORS[entry.level]}`}>
          {entry.message}
        </span>
      </div>

      {/* Expanded data */}
      <AnimatePresence>
        {expanded && hasData && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden"
          >
            <pre className="px-3 pb-2 ml-8 text-[10px] text-zinc-400 bg-zinc-900/60 rounded-b overflow-x-auto whitespace-pre-wrap break-words leading-relaxed">
              {typeof entry.data === "string"
                ? entry.data
                : JSON.stringify(entry.data, null, 2)}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Main panel ── */
interface DebugPanelProps {
  onClose: () => void;
}

export function DebugPanel({ onClose }: DebugPanelProps) {
  const [entries, setEntries]           = useState<readonly LogEntry[]>(() => debugLog.getEntries());
  const [filterLevel, setFilterLevel]   = useState<LogLevel | "all">("all");
  const [filterSource, setFilterSource] = useState<LogSource | "all">("all");
  const [autoScroll, setAutoScroll]     = useState(true);
  const [copied, setCopied]             = useState(false);
  const [search, setSearch]             = useState("");
  const listRef                         = useRef<HTMLDivElement>(null);
  const bottomRef                       = useRef<HTMLDivElement>(null);

  /* Subscribe to live updates */
  useEffect(() => {
    return debugLog.subscribe(() => setEntries([...debugLog.getEntries()]));
  }, []);

  /* Auto-scroll to bottom */
  useEffect(() => {
    if (autoScroll) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [entries, autoScroll]);

  /* Detect manual scroll to disable auto-scroll */
  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
    setAutoScroll(atBottom);
  }, []);

  /* Filtered entries */
  const filtered = entries.filter((e) => {
    if (filterLevel !== "all" && e.level !== filterLevel) return false;
    if (filterSource !== "all" && e.source !== filterSource) return false;
    if (search && !e.message.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  /* Counts */
  const counts = { error: 0, warn: 0, info: 0, debug: 0 };
  for (const e of entries) counts[e.level]++;

  /* Copy to clipboard */
  const handleCopy = useCallback(async () => {
    const text = filtered
      .map((e) => `[${fmt(e.ts)}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}${e.data ? "\n  " + JSON.stringify(e.data) : ""}`)
      .join("\n");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [filtered]);

  return (
    <motion.div
      initial={{ opacity: 0, x: 360 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 360 }}
      transition={{ type: "spring", stiffness: 320, damping: 32 }}
      className="fixed top-0 right-0 h-full w-[520px] max-w-[95vw] bg-zinc-950 border-l border-zinc-800 shadow-2xl z-50 flex flex-col"
    >
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-zinc-800 shrink-0">
        <Bug className="w-4 h-4 text-amber-400 shrink-0" />
        <span className="font-semibold text-sm text-zinc-100 flex-1">Log de Depuração</span>

        {/* Summary badges */}
        <div className="flex items-center gap-1.5">
          {counts.error > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-900/70 text-red-300 font-bold tabular-nums">
              {counts.error} erro{counts.error !== 1 ? "s" : ""}
            </span>
          )}
          {counts.warn > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-900/70 text-amber-300 font-bold tabular-nums">
              {counts.warn} aviso{counts.warn !== 1 ? "s" : ""}
            </span>
          )}
          <span className="text-[10px] text-zinc-600 tabular-nums">{entries.length} total</span>
        </div>

        <Button variant="ghost" size="icon" className="h-7 w-7 text-zinc-400 hover:text-zinc-100 shrink-0" onClick={onClose}>
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-2 px-3 py-2 border-b border-zinc-800 shrink-0">
        {/* Search */}
        <input
          type="text"
          placeholder="Buscar mensagem..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-zinc-300 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500"
        />

        {/* Level filter */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] text-zinc-600 uppercase tracking-wide w-10 shrink-0">Nível</span>
          <button
            onClick={() => setFilterLevel("all")}
            className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${filterLevel === "all" ? "bg-zinc-700 border-zinc-500 text-zinc-100" : "border-zinc-700 text-zinc-500 hover:text-zinc-300"}`}
          >
            Todos
          </button>
          {ALL_LEVELS.map((l) => (
            <button
              key={l}
              onClick={() => setFilterLevel(l === filterLevel ? "all" : l)}
              className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors capitalize ${filterLevel === l ? `${LEVEL_BADGE[l]} border-transparent` : "border-zinc-700 text-zinc-500 hover:text-zinc-300"}`}
            >
              {l} {counts[l] > 0 && <span className="ml-0.5 opacity-70">({counts[l]})</span>}
            </button>
          ))}
        </div>

        {/* Source filter */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] text-zinc-600 uppercase tracking-wide w-10 shrink-0">Fonte</span>
          <button
            onClick={() => setFilterSource("all")}
            className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${filterSource === "all" ? "bg-zinc-700 border-zinc-500 text-zinc-100" : "border-zinc-700 text-zinc-500 hover:text-zinc-300"}`}
          >
            Todas
          </button>
          {ALL_SOURCES.map((s) => (
            <button
              key={s}
              onClick={() => setFilterSource(s === filterSource ? "all" : s)}
              className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${filterSource === s ? `border-transparent bg-zinc-800 ${SOURCE_COLORS[s]}` : "border-zinc-700 text-zinc-500 hover:text-zinc-300"}`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {/* Log list */}
      <div
        ref={listRef}
        onScroll={onScroll}
        className="flex-1 overflow-y-auto"
      >
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 gap-2 text-zinc-600">
            <Bug className="w-8 h-8 opacity-30" />
            <p className="text-xs">Nenhum log encontrado</p>
          </div>
        ) : (
          filtered.map((e) => <LogRow key={e.id} entry={e} />)
        )}
        <div ref={bottomRef} />
      </div>

      {/* Footer */}
      <div className="flex items-center gap-2 px-3 py-2 border-t border-zinc-800 shrink-0">
        <span className="text-[10px] text-zinc-600 flex-1 tabular-nums">
          {filtered.length} de {entries.length} entradas
          {!autoScroll && <span className="ml-2 text-amber-500">↑ scroll manual</span>}
        </span>

        {!autoScroll && (
          <Button
            variant="ghost" size="sm"
            className="h-6 text-[10px] px-2 text-zinc-400 hover:text-zinc-100"
            onClick={() => { setAutoScroll(true); bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }}
          >
            ↓ Ir ao final
          </Button>
        )}

        <Button
          variant="ghost" size="icon"
          className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
          onClick={handleCopy}
          title="Copiar logs filtrados"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
        </Button>

        <Button
          variant="ghost" size="icon"
          className="h-7 w-7 text-zinc-400 hover:text-red-400"
          onClick={() => debugLog.clear()}
          title="Limpar logs"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </Button>
      </div>
    </motion.div>
  );
}

/* ── Floating debug button (shown in reader toolbar) ── */
interface DebugButtonProps {
  active: boolean;
  onClick: () => void;
}

export function DebugButton({ active, onClick }: DebugButtonProps) {
  const [errorCount, setErrorCount] = useState(0);

  useEffect(() => {
    const update = () => {
      const n = debugLog.getEntries().filter((e) => e.level === "error").length;
      setErrorCount(n);
    };
    update();
    return debugLog.subscribe(update);
  }, []);

  return (
    <Button
      variant="ghost" size="icon"
      className={`h-8 w-8 relative ${active ? "text-amber-400 bg-amber-400/10" : "text-zinc-500 hover:text-zinc-200"}`}
      onClick={onClick}
      title="Log de depuração"
      data-testid="btn-debug"
    >
      <Bug className="w-4 h-4" />
      {errorCount > 0 && !active && (
        <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 bg-red-500 rounded-full text-[8px] font-bold text-white flex items-center justify-center">
          {errorCount > 9 ? "!" : errorCount}
        </span>
      )}
    </Button>
  );
}
