/**
 * AudioPlayer v2 — Block-based narration system
 *
 * Root-cause fix for interruptions during long narration:
 *
 * OLD architecture: 1 HTTP request per sentence → 200+ TTS WebSocket connections
 *   per chapter → msedge-tts drops connections under load → stalls/failures.
 *
 * NEW architecture:
 *   - Sentences grouped into Blocks (consecutive same-voice, ≤ BLOCK_MAX_CHARS)
 *   - 1 TTS request per block → 5–8× fewer API calls
 *   - In-memory LRU cache (hash of text+voice+style+rate → BlobURL)
 *   - 3-block prefetch window: next 2 blocks generated in background
 *   - Sentence index estimated via timeupdate + char-ratio (no extra requests)
 *   - All HTML audio events handled: error, ended, stalled, waiting, suspend, abort
 *   - All events routed through debugLog (visible in DebugPanel)
 *   - Memory-safe: blob URLs revoked when evicted from LRU cache
 *   - Queue prevents concurrent fetches for the same block
 */
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Play, Pause, Square, SkipBack, SkipForward,
  Loader2, Sparkles, Gauge,
} from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { debugLog } from "@/lib/debug-log";

/* ─────────────────────────────────────────────── Types ── */
export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";
export type AudioProvider = "edge" | "nvidia";

class AudioHttpError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = "AudioHttpError";
  }
}

type VoiceStyle =
  | "narration" | "dialogue" | "cheerful" | "sad"
  | "excited"   | "angry"   | "whisper";

const STYLE_LABELS: Record<VoiceStyle, string> = {
  narration: "Narrando",
  dialogue:  "Diálogo",
  cheerful:  "Animado",
  sad:       "Melancólico",
  excited:   "Empolgado",
  angry:     "Intenso",
  whisper:   "Sussurro",
};

const STYLE_COLORS: Record<VoiceStyle, string> = {
  narration: "text-muted-foreground",
  dialogue:  "text-blue-400",
  cheerful:  "text-yellow-400",
  sad:       "text-indigo-400",
  excited:   "text-orange-400",
  angry:     "text-red-400",
  whisper:   "text-violet-400",
};

/* ─────────────────────────── Block data structure ── */
interface AudioBlock {
  /** Cache key — hash of text+voice+style+rate */
  id: string;
  /** Index of first sentence in the full chapter sentence array */
  startSentenceIdx: number;
  sentences: string[];
  voice: string;
  style: VoiceStyle;
  /** Text sent to TTS (sentences joined with space) */
  text: string;
  /**
   * Cumulative character offsets per sentence within `text`.
   * Used to map audio currentTime → sentence index.
   */
  charOffsets: number[];
  totalChars: number;
}

/* ─────────────────────────── Constants ── */
const NARRATOR_VOICE    = "pt-BR-AntonioNeural";
/** Max chars per block — well below TTS 5000-char limit. */
const BLOCK_MAX_CHARS   = 700;
/** LRU cache ceiling */
const CACHE_MAX         = 40;
/** How many blocks ahead to prefetch */
const PREFETCH_AHEAD    = 2;
const FETCH_TIMEOUT_MS  = 40_000;
const MAX_RETRIES       = 3;
/** Delay before skipping a failed block */
const SKIP_DELAY_MS     = 800;

/* ─────────────────────────────────── Helpers ── */

function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h) ^ s.charCodeAt(i);
    h = h >>> 0;
  }
  return h.toString(36);
}

function makeBlockId(
  text: string,
  voice: string,
  style: string,
  rate: number,
  provider: AudioProvider,
): string {
  return hashStr(`${provider}|${text}|${voice}|${style}|${rate}`);
}

function detectStyle(text: string): VoiceStyle {
  const s = text.trim();
  if (/[""\u201C\u201D\u2018\u2019'']/.test(s)) return "dialogue";
  if (s.endsWith("?") && s.length < 100) return "dialogue";
  if (s.endsWith("!")) {
    const angry = /\b(nunca|morra|mata|destrua|idiota|covarde|traidor|maldito|basta|como ousa|impossível|never|die|kill|destroy|fool|coward|traitor|damn|enough|how dare)\b/i;
    return angry.test(s) ? "angry" : "excited";
  }
  if (/\b(morreu|morte|morto|perdi|perdeu|lágrima|chorou|dor|saudade|sozinho|sofrimento|tristeza|desespero|angústia|died?|death|lost|grief|tear|wept?|sorrow|pain|alone|despair)\b/i.test(s)) return "sad";
  if (/\b(terror|medo|tremeu|monstro|demônio|ameaça|perigo|sombra|trevas|arrepio|fear|afraid|trembl|monster|demon|danger|shadow|chill)\b/i.test(s)) return "angry";
  if (/\b(atacou|lutou|batalha|combate|explosão|sangue|ferido|vitória|attack|fight|battle|explo|blood|wound|combat)\b/i.test(s)) return "excited";
  if (/\b(sussurrou|segredo|discretamente|sigiloso|whisper|murmur|quietly|secret)\b/i.test(s)) return "whisper";
  return "narration";
}

function dominantStyle(sentences: string[], immersive: boolean): VoiceStyle {
  if (!immersive) return "narration";
  const counts: Partial<Record<VoiceStyle, number>> = {};
  for (const s of sentences) {
    const st = detectStyle(s);
    counts[st] = (counts[st] ?? 0) + 1;
  }
  if ((counts.dialogue ?? 0) > 0 && sentences.length <= 3) return "dialogue";
  let best: VoiceStyle = "narration";
  let bestN = 0;
  for (const [style, n] of Object.entries(counts) as [VoiceStyle, number][]) {
    if (n > bestN) { best = style; bestN = n; }
  }
  return best;
}

function buildBlocks(
  sentences: string[],
  voices: string[],
  immersive: boolean,
  rate: number,
  provider: AudioProvider,
): AudioBlock[] {
  if (!sentences.length) return [];
  const blocks: AudioBlock[] = [];
  let i = 0;

  while (i < sentences.length) {
    const blockVoice = voices[i] ?? NARRATOR_VOICE;
    const blockSentences: string[] = [];
    let totalChars = 0;

    while (i < sentences.length) {
      const sv  = voices[i] ?? NARRATOR_VOICE;
      const txt = sentences[i].trim();
      if (!txt) { i++; continue; }
      const addLen = txt.length + (blockSentences.length > 0 ? 1 : 0);

      if (blockSentences.length > 0 && (sv !== blockVoice || totalChars + addLen > BLOCK_MAX_CHARS)) {
        break;
      }

      blockSentences.push(txt);
      totalChars += addLen;
      i++;
    }

    if (!blockSentences.length) { i++; continue; }

    const text  = blockSentences.join(" ");
    const style = dominantStyle(blockSentences, immersive);
    const id = makeBlockId(
      text,
      blockVoice,
      style,
      provider === "edge" ? rate : 0,
      provider,
    );

    const charOffsets: number[] = [];
    let offset = 0;
    for (let k = 0; k < blockSentences.length; k++) {
      charOffsets.push(offset);
      offset += blockSentences[k].length + (k < blockSentences.length - 1 ? 1 : 0);
    }

    blocks.push({
      id,
      startSentenceIdx: i - blockSentences.length,
      sentences: blockSentences,
      voice: blockVoice,
      style,
      text,
      charOffsets,
      totalChars: text.length,
    });
  }

  return blocks;
}

function estimateSentenceInBlock(block: AudioBlock, progress: number): number {
  const charPos = Math.min(progress * block.totalChars, block.totalChars - 1);
  let best = 0;
  for (let i = 0; i < block.charOffsets.length; i++) {
    if (block.charOffsets[i] <= charPos) best = i;
    else break;
  }
  return best;
}

/* ─────────────────────────────────── Waveform ── */
function WaveformViz() {
  return (
    <div className="flex items-end gap-0.5 h-5" aria-hidden>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className="waveform-bar" style={{ animationDelay: `${i * 0.08}s` }} />
      ))}
    </div>
  );
}

/* ─────────────────────────────────────── Props ── */
export interface AudioPlayerProps {
  sentences: string[];
  currentIdx: number;
  onSentenceChange: (idx: number) => void;
  voice?: string;
  voices?: string[];
  provider?: AudioProvider;
  disabled?: boolean;
  immersive?: boolean;
  onPlayingChange?: (playing: boolean) => void;
  onChapterComplete?: () => void;
}

/* ─────────────────────────────────── Component ── */
export function AudioPlayer({
  sentences,
  currentIdx,
  onSentenceChange,
  voice = NARRATOR_VOICE,
  voices,
  provider = "edge",
  disabled,
  immersive = false,
  onPlayingChange,
  onChapterComplete,
}: AudioPlayerProps) {
  const [status, setStatus]             = useState<PlayerStatus>("idle");
  const [currentStyle, setCurrentStyle] = useState<VoiceStyle>("narration");
  const [errorMessage, setErrorMessage] = useState("");
  const [rate, setRate]                 = useState(0);

  /* ── Stable prop refs ── */
  const rateRef              = useRef(rate);
  const immersiveRef         = useRef(immersive);
  const onSentenceChangeRef  = useRef(onSentenceChange);
  const onChapterCompleteRef = useRef(onChapterComplete);
  rateRef.current              = rate;
  immersiveRef.current         = immersive;
  onSentenceChangeRef.current  = onSentenceChange;
  onChapterCompleteRef.current = onChapterComplete;

  /* ── Compute blocks ── */
  const resolvedVoices = useMemo<string[]>(
    () => sentences.map((_, i) => voices?.[i] ?? voice),
    [sentences, voices, voice],
  );

  const blocks = useMemo(
    () => buildBlocks(sentences, resolvedVoices, immersive, rate, provider),
    [sentences, resolvedVoices, immersive, rate, provider],
  );
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;

  /* ── Playback refs ── */
  const audioRef              = useRef<HTMLAudioElement | null>(null);
  const shouldPlayRef         = useRef(false);
  const playingBlockIdxRef    = useRef(-1);
  const currentSentenceRef    = useRef(currentIdx);
  currentSentenceRef.current  = currentIdx;

  /* ── Cache: hash → BlobURL (LRU) ── */
  const cacheRef      = useRef<Map<string, string>>(new Map());
  const cacheOrderRef = useRef<string[]>([]);

  const cacheSet = useCallback((id: string, url: string) => {
    if (cacheRef.current.has(id)) {
      cacheOrderRef.current = cacheOrderRef.current.filter((k) => k !== id);
      cacheOrderRef.current.push(id);
      return;
    }
    if (cacheRef.current.size >= CACHE_MAX) {
      const oldest = cacheOrderRef.current.shift();
      if (oldest) {
        const oldUrl = cacheRef.current.get(oldest);
        if (oldUrl) {
          URL.revokeObjectURL(oldUrl);
          debugLog.debug("Cache", `Evicted block ${oldest.slice(0, 8)} from LRU cache`);
        }
        cacheRef.current.delete(oldest);
      }
    }
    cacheRef.current.set(id, url);
    cacheOrderRef.current.push(id);
    debugLog.debug("Cache", `Stored block ${id.slice(0, 8)} — cache size: ${cacheRef.current.size}`);
  }, []);

  /* ── Inflight requests ── */
  const inflightRef       = useRef<Map<string, Promise<string>>>(new Map());
  const fetchAbortRef     = useRef<AbortController | null>(null);
  const prefetchAbortsRef = useRef<Map<number, AbortController>>(new Map());

  /* ── Notify parent ── */
  useEffect(() => { onPlayingChange?.(status === "playing"); }, [status, onPlayingChange]);

  /* ─────────────────────────────── Fetch one block ── */
  const fetchBlock = useCallback(async (
    block: AudioBlock,
    signal: AbortSignal,
  ): Promise<string> => {
    const base = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");

    const cached = cacheRef.current.get(block.id);
    if (cached) {
      debugLog.debug("Cache", `Cache HIT block ${block.id.slice(0, 8)} (${block.sentences.length} sentences, ${block.text.length}ch)`);
      return cached;
    }

    const existing = inflightRef.current.get(block.id);
    if (existing) {
      debugLog.debug("Queue", `Coalescing request for block ${block.id.slice(0, 8)}`);
      return existing;
    }

    const t0 = Date.now();
    const promise = (async (): Promise<string> => {
      let lastErr: unknown;

      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");

        if (attempt > 0) {
          const delay = 500 * Math.pow(2, attempt - 1);
          debugLog.warn("TTS", `Retry attempt ${attempt + 1} for block ${block.id.slice(0, 8)} — waiting ${delay}ms`);
          await new Promise((r) => setTimeout(r, delay));
          if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        }

        const controller = new AbortController();
        const timer = setTimeout(() => {
          controller.abort();
          debugLog.warn("TTS", `Request timeout (${FETCH_TIMEOUT_MS}ms) block ${block.id.slice(0, 8)}`);
        }, FETCH_TIMEOUT_MS);
        // Guard: only add abort listener if signal isn't already aborted
        // (adding to an already-aborted signal fires synchronously with
        //  "signal is aborted without reason", causing an unhandled rejection)
        if (!signal.aborted) {
          signal.addEventListener("abort", () => controller.abort(), { once: true });
        } else {
          clearTimeout(timer);
          controller.abort();
          throw new DOMException("Aborted", "AbortError");
        }

        try {
          debugLog.debug("TTS", `Fetching block ${block.id.slice(0, 8)} attempt ${attempt + 1}`, {
            chars: block.text.length,
            sentences: block.sentences.length,
            voice: block.voice,
            style: block.style,
            rate: rateRef.current,
          });

          const endpoint = provider === "nvidia"
            ? "/api/tts/nvidia-synthesize"
            : "/api/tts/synthesize";
          const body = provider === "nvidia"
            ? { text: block.text, voice: block.voice, language: "pt-BR" }
            : {
                text: block.text,
                voice: block.voice,
                rate: rateRef.current,
                style: block.style,
              };
          const res = await fetch(`${base}${endpoint}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
          });

          if (!res.ok) {
            const details = await res.clone().json().catch(() => null) as
              | { error?: unknown; retryable?: unknown }
              | null;
            const msg = typeof details?.error === "string"
              ? details.error
              : `HTTP ${res.status} ${res.statusText}`;
            const retryable = typeof details?.retryable === "boolean"
              ? details.retryable
              : ![400, 401, 403, 429].includes(res.status);
            const requestError = new AudioHttpError(msg, retryable);
            debugLog.warn("TTS", `Bad response block ${block.id.slice(0, 8)}: ${msg}`);
            if (retryable && attempt < MAX_RETRIES) { lastErr = requestError; continue; }
            throw requestError;
          }

          const blob = await res.blob();

          if (blob.size < 512) {
            const msg = `Audio blob too small: ${blob.size}B — possibly truncated`;
            debugLog.warn("TTS", msg, { blockId: block.id.slice(0, 8), attempt: attempt + 1 });
            if (attempt < MAX_RETRIES) { lastErr = new Error(msg); continue; }
            throw new Error(msg);
          }

          const url = URL.createObjectURL(blob);
          cacheSet(block.id, url);

          debugLog.info("TTS", `✓ Block ${block.id.slice(0, 8)} ready`, {
            sentences: block.sentences.length,
            sizeKB: Math.round(blob.size / 1024),
            ms: Date.now() - t0,
            voice: block.voice,
            style: block.style,
          });

          return url;
        } catch (err) {
          if ((err as Error).name === "AbortError") throw err;
          if (err instanceof AudioHttpError && !err.retryable) throw err;
          lastErr = err;
          debugLog.warn("TTS", `Error attempt ${attempt + 1} block ${block.id.slice(0, 8)}: ${(err as Error).message}`);
          if (attempt >= MAX_RETRIES) throw err;
        } finally {
          clearTimeout(timer);
        }
      }

      throw lastErr ?? new Error("All retries exhausted");
    })();

    inflightRef.current.set(block.id, promise);
    promise.finally(() => inflightRef.current.delete(block.id));
    return promise;
  }, [cacheSet, provider]);

  /* ─────────────────────────────── Prefetch ahead ── */
  const prefetchAhead = useCallback((fromBlockIdx: number) => {
    const bks = blocksRef.current;
    for (let i = 1; i <= PREFETCH_AHEAD; i++) {
      const idx = fromBlockIdx + i;
      if (idx >= bks.length) break;
      const block = bks[idx];
      if (!block || cacheRef.current.has(block.id) || inflightRef.current.has(block.id)) continue;

      prefetchAbortsRef.current.get(idx)?.abort();
      const abort = new AbortController();
      prefetchAbortsRef.current.set(idx, abort);

      debugLog.debug("Queue", `Prefetching block ${idx}/${bks.length - 1} (${block.sentences.length} sentences)`);
      fetchBlock(block, abort.signal).catch((err) => {
        if ((err as Error).name !== "AbortError") {
          debugLog.warn("Queue", `Prefetch failed block ${idx}: ${(err as Error).message}`);
        }
      });
    }
  }, [fetchBlock]);

  /* ─────────────────────────── Play a specific block ── */
  const playBlockRef = useRef<(blockIdx: number) => Promise<void>>(async () => {});

  const playBlock = useCallback(async (blockIdx: number) => {
    const bks = blocksRef.current;

    if (blockIdx < 0 || blockIdx >= bks.length) {
      debugLog.info("AudioPlayer", `Chapter narration complete — total blocks: ${bks.length}`);
      shouldPlayRef.current = false;
      playingBlockIdxRef.current = -1;
      setStatus("idle");
      setCurrentStyle("narration");
      onChapterCompleteRef.current?.();
      return;
    }

    const block = bks[blockIdx];
    if (!block) {
      debugLog.error("AudioPlayer", `Block ${blockIdx} is undefined (total blocks: ${bks.length})`);
      shouldPlayRef.current = false;
      setStatus("idle");
      return;
    }

    playingBlockIdxRef.current = blockIdx;
    setStatus("loading");
    setErrorMessage("");
    setCurrentStyle(block.style);
    onSentenceChangeRef.current(block.startSentenceIdx);

    debugLog.info("AudioPlayer", `▶ Playing block ${blockIdx}/${bks.length - 1}`, {
      sentenceRange: `${block.startSentenceIdx}–${block.startSentenceIdx + block.sentences.length - 1}`,
      sentences: block.sentences.length,
      chars: block.text.length,
      voice: block.voice,
      style: block.style,
      shouldPlay: shouldPlayRef.current,
    });

    try {
      fetchAbortRef.current?.abort();
      const abort = new AbortController();
      fetchAbortRef.current = abort;

      const url = await fetchBlock(block, abort.signal);

      if (!shouldPlayRef.current) {
        debugLog.debug("AudioPlayer", `shouldPlay=false after fetch for block ${blockIdx} — aborting playback`);
        setStatus("idle");
        return;
      }

      const audio = audioRef.current!;

      debugLog.debug("AudioElement", `Setting src for block ${blockIdx} — readyState=${audio.readyState} paused=${audio.paused}`);

      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.src = url;
      audio.load();
      audio.playbackRate = provider === "nvidia"
        ? Math.max(0.5, Math.min(1.5, 1 + rateRef.current / 100))
        : 1;

      // Wait for enough data to start
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const settle = (fn: () => void) => { if (!settled) { settled = true; cleanup(); fn(); } };

        const cleanup = () => {
          audio.removeEventListener("canplaythrough", onReady);
          audio.removeEventListener("canplay",        onCanPlay);
          audio.removeEventListener("error",          onErr);
          clearTimeout(fallbackTimer);
          clearTimeout(hardTimer);
        };

        const onReady    = () => { debugLog.debug("AudioElement", `canplaythrough fired block ${blockIdx}`); settle(resolve); };
        const onCanPlay  = () => { debugLog.debug("AudioElement", `canplay fired block ${blockIdx}`); };
        const onErr      = () => {
          const err = audio.error;
          debugLog.error("AudioElement", `Load error block ${blockIdx}`, {
            code: err?.code,
            message: err?.message,
          });
          settle(() => reject(new Error(`Audio load error: ${err?.message ?? "unknown"}`)));
        };

        const fallbackTimer = setTimeout(() => {
          debugLog.warn("AudioElement", `canplaythrough timeout (3s) — switching to canplay fallback for block ${blockIdx}`);
          audio.addEventListener("canplay", onReady, { once: true });
        }, 3_000);

        const hardTimer = setTimeout(() => {
          debugLog.warn("AudioElement", `Hard timeout (6s) — proceeding anyway for block ${blockIdx} readyState=${audio.readyState}`);
          settle(resolve);
        }, 6_000);

        audio.addEventListener("canplaythrough", onReady,   { once: true });
        audio.addEventListener("canplay",        onCanPlay, { once: true });
        audio.addEventListener("error",          onErr,     { once: true });
      });

      if (!shouldPlayRef.current) {
        debugLog.debug("AudioPlayer", `shouldPlay=false after load for block ${blockIdx} — aborting`);
        setStatus("idle");
        return;
      }

      debugLog.debug("AudioElement", `Calling audio.play() for block ${blockIdx}`);
      await audio.play();
      setStatus("playing");

      debugLog.info("AudioPlayer", `▶▶ Audio playing block ${blockIdx} — duration=${audio.duration?.toFixed(2)}s`);

      prefetchAhead(blockIdx);

    } catch (err) {
      if ((err as Error).name === "AbortError") {
        debugLog.debug("AudioPlayer", `Block ${blockIdx} aborted`);
        setStatus("idle");
        return;
      }

      if (err instanceof AudioHttpError && !err.retryable) {
        shouldPlayRef.current = false;
        playingBlockIdxRef.current = -1;
        setErrorMessage(err.message);
        setStatus("error");
        return;
      }

      debugLog.error("AudioPlayer", `Block ${blockIdx} failed — will skip`, {
        error: (err as Error).message,
        shouldPlay: shouldPlayRef.current,
        nextBlock: playingBlockIdxRef.current + 1,
      });

      if (shouldPlayRef.current) {
        const next = playingBlockIdxRef.current + 1;
        debugLog.warn("AudioPlayer", `Auto-skipping block ${blockIdx} → ${next}`);
        setTimeout(() => {
          if (shouldPlayRef.current) playBlockRef.current(next);
        }, SKIP_DELAY_MS);
        setStatus("loading");
      } else {
        setStatus("idle");
      }
    }
  }, [fetchBlock, prefetchAhead, provider]);

  useEffect(() => { playBlockRef.current = playBlock; }, [playBlock]);

  /* ─────────────────────── Create HTMLAudioElement (once) ── */
  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;
    debugLog.info("AudioElement", "HTMLAudioElement created");

    const onTimeUpdate = () => {
      const bidx = playingBlockIdxRef.current;
      const bks  = blocksRef.current;
      if (bidx < 0 || bidx >= bks.length) return;
      const block = bks[bidx];
      if (!block || audio.duration <= 0) return;
      const progress   = audio.currentTime / audio.duration;
      const inBlockIdx = estimateSentenceInBlock(block, progress);
      const globalIdx  = block.startSentenceIdx + inBlockIdx;
      if (globalIdx !== currentSentenceRef.current) {
        onSentenceChangeRef.current(globalIdx);
      }
    };

    const onEnded = () => {
      const bidx = playingBlockIdxRef.current;
      debugLog.info("AudioElement", `ended event — block ${bidx} shouldPlay=${shouldPlayRef.current}`);
      if (!shouldPlayRef.current) {
        debugLog.debug("AudioPlayer", "ended: shouldPlay=false, staying idle");
        return;
      }
      const nextBlock = bidx + 1;
      debugLog.info("AudioPlayer", `Block ${bidx} finished → advancing to block ${nextBlock}`);
      playBlockRef.current(nextBlock);
    };

    const onError = (e: Event) => {
      const src = (e.target as HTMLAudioElement).src;
      if (!src || src === "" || src === window.location.href) return;
      const err = (e.target as HTMLAudioElement).error;
      debugLog.error("AudioElement", `error event during playback`, {
        code: err?.code,
        message: err?.message,
        src: src.slice(0, 60),
        shouldPlay: shouldPlayRef.current,
        blockIdx: playingBlockIdxRef.current,
      });
      if (!shouldPlayRef.current) return;
      const next = playingBlockIdxRef.current + 1;
      debugLog.warn("AudioPlayer", `Recovering from playback error — skipping to block ${next}`);
      setTimeout(() => {
        if (shouldPlayRef.current) playBlockRef.current(next);
      }, SKIP_DELAY_MS);
    };

    const onStall = () => {
      if (!shouldPlayRef.current || audio.paused) return;
      debugLog.warn("AudioElement", `stalled event — block ${playingBlockIdxRef.current}`, {
        currentTime: audio.currentTime,
        readyState: audio.readyState,
        networkState: audio.networkState,
      });
      const currentTime = audio.currentTime;
      audio.pause();
      setTimeout(() => {
        if (!shouldPlayRef.current) return;
        if (audio.src && audio.src !== window.location.href) {
          debugLog.info("AudioElement", "Attempting stall recovery (pause/play)");
          audio.currentTime = currentTime;
          audio.play().catch((err) => {
            debugLog.error("AudioElement", `Stall recovery failed: ${(err as Error).message} — skipping block`);
            const next = playingBlockIdxRef.current + 1;
            playBlockRef.current(next);
          });
        }
      }, 500);
    };

    const onWaiting = () => {
      if (shouldPlayRef.current) {
        debugLog.debug("AudioElement", `waiting event — block ${playingBlockIdxRef.current} currentTime=${audio.currentTime.toFixed(2)}s`);
      }
    };

    const onSuspend = () => {
      debugLog.debug("AudioElement", `suspend event — block ${playingBlockIdxRef.current} readyState=${audio.readyState}`);
    };

    const onAbort = () => {
      debugLog.debug("AudioElement", `abort event — block ${playingBlockIdxRef.current}`);
    };

    const onPlay = () => {
      debugLog.debug("AudioElement", `play event — block ${playingBlockIdxRef.current}`);
    };

    const onPause = () => {
      debugLog.debug("AudioElement", `pause event — block ${playingBlockIdxRef.current} shouldPlay=${shouldPlayRef.current}`);
    };

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("ended",      onEnded);
    audio.addEventListener("error",      onError);
    audio.addEventListener("stalled",    onStall);
    audio.addEventListener("waiting",    onWaiting);
    audio.addEventListener("suspend",    onSuspend);
    audio.addEventListener("abort",      onAbort);
    audio.addEventListener("play",       onPlay);
    audio.addEventListener("pause",      onPause);

    return () => {
      debugLog.info("AudioElement", "HTMLAudioElement destroyed — cleaning up");
      shouldPlayRef.current = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("ended",      onEnded);
      audio.removeEventListener("error",      onError);
      audio.removeEventListener("stalled",    onStall);
      audio.removeEventListener("waiting",    onWaiting);
      audio.removeEventListener("suspend",    onSuspend);
      audio.removeEventListener("abort",      onAbort);
      audio.removeEventListener("play",       onPlay);
      audio.removeEventListener("pause",      onPause);
      for (const url of cacheRef.current.values()) URL.revokeObjectURL(url);
      cacheRef.current.clear();
      cacheOrderRef.current = [];
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── When blocks change, update the ref silently.
   *    DO NOT stop playback — voice assignments load async after characters
   *    are fetched, which would always interrupt the first block. The current
   *    block is already fetched and playing; future blocks will use the new
   *    layout automatically via blocksRef. Only sentence count changes
   *    (chapter navigation) justify a hard stop — those are handled by the
   *    chapter transition logic in the reader page.
   * ── */
  useEffect(() => {
    const prev = blocksRef.current;
    blocksRef.current = blocks;
    if (prev === blocks) return;

    debugLog.debug("AudioPlayer", "Blocks rebuilt", {
      newBlockCount: blocks.length,
      wasPlaying: shouldPlayRef.current,
    });

    // Cancel stale prefetch requests — they were for the old block layout
    for (const ac of prefetchAbortsRef.current.values()) ac.abort();
    prefetchAbortsRef.current.clear();

    // Re-launch prefetch for the new layout if currently playing
    if (shouldPlayRef.current && playingBlockIdxRef.current >= 0) {
      prefetchAhead(playingBlockIdxRef.current);
    }
  }, [blocks, prefetchAhead]);

  /* ─────────────────────────────────── Stop all ── */
  const stopAll = useCallback(() => {
    debugLog.info("AudioPlayer", `Stop requested — was shouldPlay=${shouldPlayRef.current} block=${playingBlockIdxRef.current}`);
    shouldPlayRef.current = false;
    fetchAbortRef.current?.abort();
    for (const ac of prefetchAbortsRef.current.values()) ac.abort();
    prefetchAbortsRef.current.clear();
    const audio = audioRef.current;
    if (audio) { audio.pause(); audio.removeAttribute("src"); }
    playingBlockIdxRef.current = -1;
    setStatus("idle");
    setCurrentStyle("narration");
  }, []);

  /* ── Find block index for a sentence index ── */
  const findBlockForSentence = useCallback((sentenceIdx: number): number => {
    const bks = blocksRef.current;
    for (let i = bks.length - 1; i >= 0; i--) {
      if (bks[i].startSentenceIdx <= sentenceIdx) return i;
    }
    return 0;
  }, []);

  /* ─────────────────────────── Public controls ── */
  const play = useCallback(() => {
    debugLog.info("AudioPlayer", `Play — from sentence ${currentSentenceRef.current} / ${sentences.length}`);
    shouldPlayRef.current = true;
    const blockIdx = findBlockForSentence(currentSentenceRef.current);
    debugLog.debug("AudioPlayer", `Resolved to block ${blockIdx}`);
    playBlockRef.current(blockIdx);
  }, [findBlockForSentence, sentences.length]);

  const pause = useCallback(() => {
    debugLog.info("AudioPlayer", `Pause — block ${playingBlockIdxRef.current}`);
    shouldPlayRef.current = false;
    audioRef.current?.pause();
    setStatus("paused");
  }, []);

  const resume = useCallback(() => {
    debugLog.info("AudioPlayer", `Resume — status was ${status} block=${playingBlockIdxRef.current}`);
    shouldPlayRef.current = true;
    const audio = audioRef.current;
    if (audio && audio.src && audio.src !== window.location.href && status === "paused") {
      audio.play()
        .then(() => setStatus("playing"))
        .catch((err) => {
          debugLog.warn("AudioPlayer", `Resume play() failed: ${(err as Error).message} — re-fetching block`);
          const blockIdx = findBlockForSentence(currentSentenceRef.current);
          playBlockRef.current(blockIdx);
        });
    } else {
      const blockIdx = findBlockForSentence(currentSentenceRef.current);
      debugLog.debug("AudioPlayer", `Resume: no src — starting from block ${blockIdx}`);
      playBlockRef.current(blockIdx);
    }
  }, [status, findBlockForSentence]);

  const skipBack = useCallback(() => {
    const newIdx = Math.max(0, currentIdx - 1);
    debugLog.debug("AudioPlayer", `Skip back → sentence ${newIdx}`);
    if (shouldPlayRef.current) {
      onSentenceChangeRef.current(newIdx);
      const blockIdx = findBlockForSentence(newIdx);
      playBlockRef.current(blockIdx);
    } else {
      onSentenceChangeRef.current(newIdx);
    }
  }, [currentIdx, findBlockForSentence]);

  const skipForward = useCallback(() => {
    const newIdx = Math.min(sentences.length - 1, currentIdx + 1);
    debugLog.debug("AudioPlayer", `Skip forward → sentence ${newIdx}`);
    if (shouldPlayRef.current) {
      onSentenceChangeRef.current(newIdx);
      const blockIdx = findBlockForSentence(newIdx);
      playBlockRef.current(blockIdx);
    } else {
      onSentenceChangeRef.current(newIdx);
    }
  }, [currentIdx, sentences.length, findBlockForSentence]);

  const handleRateChange = useCallback((newRate: number) => {
    debugLog.info("AudioPlayer", `Rate changed: ${rate}% → ${newRate}%`);
    setRate(newRate);
    if (shouldPlayRef.current) stopAll();
  }, [rate, stopAll]);

  /* ─────────────────────────────────── UI ── */
  const isPlaying = status === "playing";
  const isLoading = status === "loading";

  const progressPct = useMemo(
    () => ((currentIdx + 1) / Math.max(1, sentences.length)) * 100,
    [currentIdx, sentences.length],
  );

  return (
    <div className="flex flex-col gap-3 w-full">
      {/* Progress bar */}
      <div className="flex items-center gap-3">
        <span className="text-xs font-mono text-muted-foreground w-16 shrink-0 tabular-nums">
          {currentIdx + 1} / {sentences.length}
        </span>
        <div className="flex-1 h-1.5 bg-secondary rounded-full overflow-hidden">
          <div
            className="progress-bar-fill transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        {provider === "edge" && immersive && isPlaying && (
          <div className={`flex items-center gap-1 text-[10px] font-medium shrink-0 ${STYLE_COLORS[currentStyle]}`}>
            <Sparkles className="w-3 h-3" />
            <span>{STYLE_LABELS[currentStyle]}</span>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        {/* Play / Pause / Skip */}
        <div className="flex items-center gap-2">
          <Button
            variant="ghost" size="icon"
            onClick={skipBack}
            disabled={disabled || currentIdx <= 0}
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            data-testid="btn-skip-back"
          >
            <SkipBack className="w-4 h-4" />
          </Button>

          {isLoading ? (
            <div className="h-10 w-10 flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
            </div>
          ) : isPlaying ? (
            <Button
              size="icon" onClick={pause}
              className="h-10 w-10 bg-primary hover:bg-primary/90 text-primary-foreground rounded-full"
              data-testid="btn-pause"
            >
              <Pause className="w-4 h-4" />
            </Button>
          ) : (
            <Button
              size="icon"
              onClick={status === "paused" ? resume : play}
              disabled={disabled || sentences.length === 0}
              className="h-10 w-10 bg-primary hover:bg-primary/90 text-primary-foreground rounded-full"
              data-testid="btn-play"
            >
              <Play className="w-4 h-4 ml-0.5" />
            </Button>
          )}

          <Button
            variant="ghost" size="icon"
            onClick={skipForward}
            disabled={disabled || currentIdx >= sentences.length - 1}
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            data-testid="btn-skip-forward"
          >
            <SkipForward className="w-4 h-4" />
          </Button>

          {(isPlaying || isLoading) && (
            <Button
              variant="ghost" size="icon" onClick={stopAll}
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              data-testid="btn-stop"
            >
              <Square className="w-4 h-4" />
            </Button>
          )}

          {isPlaying && <WaveformViz />}
        </div>

        {/* Speed control */}
        <div className="flex items-center gap-2">
          <Gauge className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <Slider
            value={[rate]}
            min={-50} max={50} step={5}
            onValueChange={([v]) => handleRateChange(v)}
            className="w-24"
            data-testid="slider-rate"
          />
          <span className="text-xs text-muted-foreground w-12 font-mono tabular-nums">
            {rate > 0 ? "+" : ""}{rate}%
          </span>
        </div>
      </div>

      {status === "error" && (
        <p className="text-xs text-destructive">
          {errorMessage || "Falha no áudio — verifique sua conexão e tente novamente."}
        </p>
      )}
    </div>
  );
}
