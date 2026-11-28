import { Router, type IRouter } from "express";
import { NvidiaSynthesizeSpeechBody } from "@workspace/api-zod";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { logger } from "../lib/logger";
import {
  listMagpieVoices,
  NvidiaTtsUpstreamError,
  resolveMagpieVoice,
  synthesizeWithMagpie,
} from "../lib/nvidia-tts";

const router: IRouter = Router();

export const NARRATOR_VOICE = "pt-BR-AntonioNeural";

// Voices currently exposed by Microsoft Edge TTS for Portuguese. Keep this
// explicit so an invalid stored assignment produces a useful server log
// instead of silently returning a generic synthesis failure.
const VALID_PORTUGUESE_VOICES = new Set([
  "pt-BR-AntonioNeural",
  "pt-BR-FranciscaNeural",
  "pt-BR-ThalitaMultilingualNeural",
  "pt-PT-DuarteNeural",
  "pt-PT-RaquelNeural",
]);

const STYLE_PROSODY: Record<string, { rateDelta: number; pitch: string; volume?: string }> = {
  narration:  { rateDelta: 0,   pitch: "+0Hz"  },
  dialogue:   { rateDelta: 8,   pitch: "+3Hz"  },
  cheerful:   { rateDelta: 12,  pitch: "+8Hz",  volume: "+10%" },
  sad:        { rateDelta: -18, pitch: "-5Hz",  volume: "-5%"  },
  excited:    { rateDelta: 20,  pitch: "+12Hz", volume: "+15%" },
  angry:      { rateDelta: 10,  pitch: "-6Hz",  volume: "+12%" },
  whisper:    { rateDelta: -28, pitch: "-4Hz",  volume: "-12%" },
};

/** Sanitiza o texto antes de enviar ao TTS — remove chars que confundem o serviço */
function sanitizeText(text: string): string {
  return text
    .trim()
    .replace(/[""]/g, '"')
    .replace(/['']/g, "'")
    .replace(/—/g, " - ")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .substring(0, 4800); // margem de segurança abaixo do limite de 5000
}

/** Chama msedge-tts com retry automático — trata drops de WebSocket */
async function synthesizeWithRetry(
  voice: string,
  text: string,
  options: Record<string, string>,
  maxAttempts = 3,
): Promise<Buffer> {
  let lastErr: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      // backoff exponencial: 400ms, 800ms
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);

      const { audioStream } = tts.toStream(text, options);
      const chunks: Buffer[] = [];

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("TTS stream timeout")), 30_000);
        audioStream.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on("end", () => { clearTimeout(timeout); resolve(); });
        audioStream.on("error", (err) => { clearTimeout(timeout); reject(err); });
      });

      const buf = Buffer.concat(chunks);

      // Buffer muito pequeno indica dado truncado — forçar retry
      if (buf.length < 1024) {
        throw new Error(`Audio buffer too small (${buf.length} bytes) — likely truncated`);
      }

      return buf;
    } catch (err) {
      lastErr = err;
      logger.warn({ err, attempt, voice }, "TTS attempt failed, retrying...");
    }
  }

  throw lastErr;
}

// GET /tts/voices
router.get("/tts/voices", async (_req, res): Promise<void> => {
  try {
    const tts = new MsEdgeTTS();
    const voices = await tts.getVoices();
    res.json(voices);
  } catch (err) {
    logger.error({ err }, "Failed to fetch TTS voices");
    res.status(500).json({ error: "Falha ao buscar vozes" });
  }
});

// GET /tts/nvidia-voices — optional hosted NVIDIA Magpie voices
router.get("/tts/nvidia-voices", async (req, res): Promise<void> => {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({ error: "NVIDIA TTS não configurado: adicione NVIDIA_API_KEY aos Secrets." });
    return;
  }

  try {
    res.json(await listMagpieVoices(apiKey));
  } catch (err) {
    const upstreamStatus = err instanceof NvidiaTtsUpstreamError ? err.upstreamStatus : undefined;
    req.log.warn({ upstreamStatus }, "Failed to fetch NVIDIA Magpie voices");
    res.status(upstreamStatus === 429 ? 429 : 502).json({
      error: "Não foi possível consultar as vozes NVIDIA Magpie.",
      retryable: upstreamStatus !== 429,
    });
  }
});

// POST /tts/synthesize
router.post("/tts/synthesize", async (req, res): Promise<void> => {
  const {
    text,
    voice = NARRATOR_VOICE,
    rate = 0,
    style = "narration",
  } = req.body as {
    text?: string;
    voice?: string;
    rate?: number;
    style?: string;
  };

  if (!text || typeof text !== "string" || text.trim().length === 0) {
    res.status(400).json({ error: "text é obrigatório" });
    return;
  }

  if (text.length > 5000) {
    res.status(400).json({ error: "text deve ter no máximo 5000 caracteres" });
    return;
  }

  const cleanText = sanitizeText(text);
  const prosody   = STYLE_PROSODY[style] ?? STYLE_PROSODY.narration;
  const totalRate = Math.max(-80, Math.min(100, (Number(rate) || 0) + prosody.rateDelta));
  const rateStr   = `${totalRate >= 0 ? "+" : ""}${totalRate}%`;

  if (!VALID_PORTUGUESE_VOICES.has(voice)) {
    logger.error({ voice, supportedVoices: [...VALID_PORTUGUESE_VOICES] }, "Unsupported TTS voice requested");
    res.status(400).json({ error: `Voz TTS não suportada: ${voice}` });
    return;
  }

  const options: Record<string, string> = { rate: rateStr, pitch: prosody.pitch };
  if (prosody.volume) options.volume = prosody.volume;

  try {
    const audioBuffer = await synthesizeWithRetry(voice, cleanText, options);

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBuffer.length);
    res.setHeader("Cache-Control", "no-store");
    res.end(audioBuffer);
  } catch (err) {
    logger.error({ err }, "TTS synthesis failed after all retries");
    if (!res.headersSent) res.status(500).json({ error: "Falha na síntese de voz" });
  }
});

// POST /tts/nvidia-synthesize — NVIDIA returns WAV, unlike the Edge MP3 route.
router.post("/tts/nvidia-synthesize", async (req, res): Promise<void> => {
  const parsed = NvidiaSynthesizeSpeechBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message, retryable: false });
    return;
  }

  const { text, voice = NARRATOR_VOICE, language = "pt-BR" } = parsed.data;
  if (text.trim().length === 0) {
    res.status(400).json({ error: "text é obrigatório", retryable: false });
    return;
  }
  if (language !== "pt-BR") {
    res.status(400).json({ error: "O provedor Magpie está configurado para português brasileiro (pt-BR).", retryable: false });
    return;
  }

  const mappedVoice = typeof voice === "string" ? resolveMagpieVoice(voice) : null;
  if (!mappedVoice) {
    res.status(400).json({ error: "Voz incompatível com NVIDIA Magpie.", retryable: false });
    return;
  }

  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      error: "NVIDIA TTS não configurado: adicione NVIDIA_API_KEY aos Secrets ou selecione Microsoft Edge.",
      retryable: false,
    });
    return;
  }

  try {
    const audioBuffer = await synthesizeWithMagpie({
      apiKey,
      text: text.trim(),
      voice: mappedVoice,
    });

    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Content-Length", audioBuffer.length);
    res.setHeader("Cache-Control", "no-store");
    res.end(audioBuffer);
  } catch (err) {
    const upstreamStatus = err instanceof NvidiaTtsUpstreamError ? err.upstreamStatus : undefined;
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    const status = timedOut ? 504 : upstreamStatus === 429 ? 429 : upstreamStatus === 503 ? 503 : 502;
    const retryable = timedOut || status === 503 || (upstreamStatus !== undefined && upstreamStatus >= 500);
    req.log.warn({ upstreamStatus, timedOut }, "NVIDIA Magpie synthesis failed");
    res.status(status).json({
      error: status === 429
        ? "Limite temporário da NVIDIA atingido. Aguarde e tente novamente."
        : status === 503
          ? "NVIDIA Magpie está temporariamente indisponível."
          : timedOut
            ? "A solicitação à NVIDIA excedeu o tempo limite."
            : "Falha ao gerar áudio com NVIDIA Magpie.",
      retryable,
    });
  }
});

export default router;
