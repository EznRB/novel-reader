---
name: Voice assignment algorithm
description: How sentence-level character voice detection works and what bugs were fixed.
---

# Sentence Voice Assignment — NoveLit

## How it works
`buildSentenceVoices(sentences, charVoiceMap)` in `reader.tsx` assigns a TTS voice to each sentence.

Detection pipeline (in order):
1. **Narration** (non-dialogue): if contains `ATTR_VERBS` + known character name → update `lastSpeaker` (for carry-forward). Return NARRATOR_VOICE.
2. **Dialogue inline**: "— Texto, disse Klein." → inline attribution → speaker's voice.
3. **Dialogue look-ahead 1**: next sentence must be NARRATION (not dialogue) + ATTR_VERBS + name.
4. **Dialogue look-back 1**: prev sentence must be NARRATION (not dialogue) + ATTR_VERBS + name.
5. **Carry-forward**: no attribution found → use `lastSpeaker`.
6. **Fallback**: NARRATOR_VOICE.

## Critical rules
- Look-ahead/look-back **only** on narration sentences (those NOT starting with `—`). Looking at dialogue sentences causes false positives — e.g. finding "disse Klein" in the NEXT dialogue line instead of the current one.
- Narration sentences that contain ATTR_VERBS + name **must update `lastSpeaker`** even though they return NARRATOR_VOICE. This handles "Dunn Smith finalmente falou:" introducing the next block of dialogue.
- `splitSentences` must include `—` in the lookahead to split `"Klein disse. — Texto."` into two sentences. Without it, the sentence starts with "Klein" and `isDialogue = false`.

## Bugs fixed (history)
- `splitSentences` regex did NOT include `—` in the lookahead char class → narration+dialogue fused into one sentence that started with the narrator's name → always NARRATOR_VOICE.
- Look-ahead window was 2 sentences → grabbed the NEXT speaker change context (e.g. "Dunn Smith falou:" 2 lines later), attributing the wrong speaker to the current dialogue line.
- Narration sentences never updated `lastSpeaker` → carry-forward was always stale.

## `splitSentences` key rule
Also splits on `\n+(?=—)` so dialogue on new lines (without double newline) gets its own sentence.

**Why:** Portuguese novels often format dialogue as `Narração.\n— Fala.` with a single newline rather than a paragraph break.
