import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseMagpieVoiceResponse,
  resolveMagpieVoice,
  synthesizeWithMagpie,
} from "./nvidia-tts.ts";

describe("Magpie voice mapping", () => {
  it("maps the reader's Edge voices to supported Brazilian voices", () => {
    assert.equal(resolveMagpieVoice("pt-BR-AntonioNeural"), "Magpie-Multilingual.PT-BR.Diego");
    assert.equal(resolveMagpieVoice("pt-BR-FranciscaNeural"), "Magpie-Multilingual.PT-BR.Louise");
    assert.equal(resolveMagpieVoice("pt-BR-ThalitaMultilingualNeural"), "Magpie-Multilingual.PT-BR.Isabela");
    assert.equal(resolveMagpieVoice(), "Magpie-Multilingual.PT-BR.Diego");
    assert.equal(resolveMagpieVoice("unknown-voice"), null);
  });

  it("filters the NVIDIA voice list to supported pt-BR Magpie voices", () => {
    const voices = parseMagpieVoiceResponse({
      "en-US,pt-BR": {
        voices: [
          "Magpie-Multilingual.EN-US.Aria",
          "Magpie-Multilingual.PT-BR.Diego",
          "Magpie-Multilingual.PT-BR.Louise",
          "Unknown.PT-BR.Voice",
        ],
      },
    });

    assert.deepEqual(voices.map(({ id }) => id), [
      "Magpie-Multilingual.PT-BR.Diego",
      "Magpie-Multilingual.PT-BR.Louise",
    ]);
  });

  it("sends multipart data and returns the WAV response", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(new Uint8Array(600), {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    };

    const audio = await synthesizeWithMagpie(
      { apiKey: "test-key", text: "Olá, mundo.", voice: "pt-BR-AntonioNeural" },
      fetcher,
    );

    assert.equal(audio.length, 600);
    assert.match(capturedUrl, /\/v1\/audio\/synthesize$/);
    assert.equal((capturedInit?.headers as Record<string, string>).Authorization, "Bearer test-key");
    const form = capturedInit?.body as FormData;
    assert.equal(form.get("text"), "Olá, mundo.");
    assert.equal(form.get("language"), "pt-BR");
    assert.equal(form.get("voice"), "Magpie-Multilingual.PT-BR.Diego");
    assert.equal(form.get("sample_rate_hz"), "44100");
  });

  it("rejects an unsupported voice before making a network request", async () => {
    let requested = false;
    const fetcher: typeof fetch = async () => {
      requested = true;
      return new Response();
    };

    await assert.rejects(
      synthesizeWithMagpie({ apiKey: "test-key", text: "Olá.", voice: "not-supported" }, fetcher),
      /Unsupported NVIDIA Magpie voice/,
    );
    assert.equal(requested, false);
  });
});
