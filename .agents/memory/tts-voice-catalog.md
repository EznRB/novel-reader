---
name: TTS voice catalog
description: Supported Portuguese voices in the current msedge-tts catalog.
---

# Portuguese TTS Voice Catalog

The current `msedge-tts` catalog exposes only these Portuguese voices:

- `pt-BR-AntonioNeural`
- `pt-BR-FranciscaNeural`
- `pt-BR-ThalitaMultilingualNeural`
- `pt-PT-DuarteNeural`
- `pt-PT-RaquelNeural`

Names such as `pt-BR-FabioNeural`, `pt-BR-DonatoNeural`, and `pt-BR-GiovannaNeural` may look plausible but are rejected by the service and return synthesis errors.

**Why:** The character voice assignment system previously used a larger hard-coded catalog than the live service supported. The frontend correctly selected those assignments, but the backend could not synthesize them, making every character block fail.

**How to apply:** Keep character assignment pools and TTS validation in sync with `/api/tts/voices`; do not reintroduce unavailable voices.