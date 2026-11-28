import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findSentenceAtPosition, getSentenceOffsets } from "./reader-progress.ts";

describe("reader progress offsets", () => {
  const content = "First sentence.\n\nSecond sentence. First sentence.";
  const sentences = ["First sentence.", "Second sentence.", "First sentence."];
  const offsets = getSentenceOffsets(content, sentences);

  it("finds offsets for repeated sentences in order", () => {
    assert.deepEqual(offsets, [0, 17, 34]);
  });

  it("restores the sentence containing the saved character position", () => {
    assert.equal(findSentenceAtPosition(offsets, sentences, 20), 1);
    assert.equal(findSentenceAtPosition(offsets, sentences, 34), 2);
  });

  it("handles the beginning, empty text, and positions past the chapter", () => {
    assert.equal(findSentenceAtPosition(offsets, sentences, 0), 0);
    assert.equal(findSentenceAtPosition([], [], 20), 0);
    assert.equal(findSentenceAtPosition(offsets, sentences, 1000), 2);
  });
});
