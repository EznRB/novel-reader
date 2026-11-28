export const NVIDIA_MAGPIE_API_BASE =
  "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com";

const MAGPIE_PT_BR_VOICES = [
  "Magpie-Multilingual.PT-BR.Diego",
  "Magpie-Multilingual.PT-BR.Louise",
  "Magpie-Multilingual.PT-BR.Isabela",
] as const;

const EDGE_TO_MAGPIE_VOICE: Record<string, (typeof MAGPIE_PT_BR_VOICES)[number]> = {
  "pt-BR-AntonioNeural": "Magpie-Multilingual.PT-BR.Diego",
  "pt-PT-DuarteNeural": "Magpie-Multilingual.PT-BR.Diego",
  "pt-BR-FranciscaNeural": "Magpie-Multilingual.PT-BR.Louise",
  "pt-PT-RaquelNeural": "Magpie-Multilingual.PT-BR.Louise",
  "pt-BR-ThalitaMultilingualNeural": "Magpie-Multilingual.PT-BR.Isabela",
};

export interface MagpieVoice {
  id: string;
  label: string;
  gender: string;
}

export class NvidiaTtsUpstreamError extends Error {
  readonly upstreamStatus: number;

  constructor(upstreamStatus: number) {
    super(`NVIDIA TTS returned HTTP ${upstreamStatus}`);
    this.name = "NvidiaTtsUpstreamError";
    this.upstreamStatus = upstreamStatus;
  }
}

export function resolveMagpieVoice(voice?: string): string | null {
  if (!voice) return MAGPIE_PT_BR_VOICES[0];
  if ((MAGPIE_PT_BR_VOICES as readonly string[]).includes(voice)) return voice;
  return EDGE_TO_MAGPIE_VOICE[voice] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMagpieVoiceResponse(payload: unknown): MagpieVoice[] {
  const groups = Array.isArray(payload)
    ? [payload]
    : isRecord(payload)
      ? Object.values(payload)
      : [];

  const candidates = groups.flatMap((group) => {
    if (Array.isArray(group)) return group;
    return isRecord(group) && Array.isArray(group.voices) ? group.voices : [];
  });
  const found = new Set(
    candidates.filter(
      (voice): voice is string =>
        typeof voice === "string" &&
        (MAGPIE_PT_BR_VOICES as readonly string[]).includes(voice),
    ),
  );

  return MAGPIE_PT_BR_VOICES
    .filter((id) => found.has(id))
    .map((id) => ({
      id,
      label: id.split(".").at(-1) ?? id,
      gender: id.endsWith(".Diego") ? "male" : "female",
    }));
}

export async function listMagpieVoices(
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<MagpieVoice[]> {
  const response = await fetcher(`${NVIDIA_MAGPIE_API_BASE}/v1/audio/list_voices`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) throw new NvidiaTtsUpstreamError(response.status);
  return parseMagpieVoiceResponse(await response.json());
}

export async function synthesizeWithMagpie(
  input: { apiKey: string; text: string; voice?: string },
  fetcher: typeof fetch = fetch,
): Promise<Buffer> {
  const voice = resolveMagpieVoice(input.voice);
  if (!voice) throw new Error("Unsupported NVIDIA Magpie voice");

  const form = new FormData();
  form.append("text", input.text);
  form.append("language", "pt-BR");
  form.append("voice", voice);
  form.append("encoding", "LINEAR_PCM");
  form.append("sample_rate_hz", "44100");

  const response = await fetcher(`${NVIDIA_MAGPIE_API_BASE}/v1/audio/synthesize`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      Accept: "audio/wav",
    },
    body: form,
    signal: AbortSignal.timeout(40_000),
  });

  if (!response.ok) throw new NvidiaTtsUpstreamError(response.status);
  if (!response.headers.get("content-type")?.toLowerCase().includes("audio/wav")) {
    throw new Error("NVIDIA TTS returned an unexpected audio format");
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length < 512) throw new Error("NVIDIA TTS returned an incomplete audio file");
  return audio;
}
