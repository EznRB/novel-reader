import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveSafeChapterLimit } from "./ai-safety.ts";

describe("resolveSafeChapterLimit", () => {
  it("defaults to the first chapter when no saved progress exists", () => {
    assert.equal(resolveSafeChapterLimit(40, undefined), 1);
  });

  it("never allows a client request beyond saved progress", () => {
    assert.equal(resolveSafeChapterLimit(40, 6, 20), 6);
  });

  it("allows a narrower chapter range", () => {
    assert.equal(resolveSafeChapterLimit(40, 6, 3), 3);
  });

  it("never returns a chapter beyond the book length", () => {
    assert.equal(resolveSafeChapterLimit(4, 12, 9), 4);
  });
});
