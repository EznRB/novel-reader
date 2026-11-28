import assert from "node:assert/strict";
import { describe, it } from "node:test";
import AdmZip from "adm-zip";
import {
  EpubArchiveLimitError,
  MAX_EPUB_ENTRIES,
  MAX_EPUB_TEXT_ENTRY_BYTES,
  readEpubTextEntries,
} from "./epub-archive.ts";

describe("EPUB archive limits", () => {
  it("reads normal XHTML entries", () => {
    const zip = new AdmZip();
    zip.addFile("OPS/chapter.xhtml", Buffer.from("<p>Chapter text</p>"));

    assert.equal(readEpubTextEntries(zip)["OPS/chapter.xhtml"], "<p>Chapter text</p>");
  });

  it("rejects archives with too many entries before extracting text", () => {
    const entries = Array.from({ length: MAX_EPUB_ENTRIES + 1 }, () => ({
      isDirectory: true,
      entryName: "folder/",
      header: { size: 0, compressedSize: 0 },
      getData: () => Buffer.alloc(0),
    }));
    const zip = { getEntries: () => entries } as unknown as AdmZip;

    assert.throws(() => readEpubTextEntries(zip), EpubArchiveLimitError);
  });

  it("rejects oversized declared text before decompression", () => {
    const zip = {
      getEntries: () => [{
        isDirectory: false,
        entryName: "OPS/chapter.xhtml",
        header: { size: MAX_EPUB_TEXT_ENTRY_BYTES + 1, compressedSize: 1 },
        getData: () => {
          throw new Error("Oversized entries must not be decompressed");
        },
      }],
    } as unknown as AdmZip;

    assert.throws(() => readEpubTextEntries(zip), EpubArchiveLimitError);
  });
});
