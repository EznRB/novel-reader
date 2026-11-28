import AdmZip from "adm-zip";
import type { EpubTextEntries } from "./epub-parser";

export const MAX_EPUB_ENTRIES = 10_000;
export const MAX_EPUB_TEXT_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_EPUB_TOTAL_TEXT_BYTES = 80 * 1024 * 1024;
const MAX_TEXT_COMPRESSION_RATIO = 1_000;

export class EpubArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EpubArchiveLimitError";
  }
}

function isTextEntry(name: string): boolean {
  const lowerName = name.toLowerCase();
  return (
    lowerName.endsWith(".html") ||
    lowerName.endsWith(".htm") ||
    lowerName.endsWith(".xhtml") ||
    lowerName.endsWith(".opf") ||
    lowerName.endsWith(".ncx") ||
    lowerName.endsWith("container.xml")
  );
}

export function readEpubTextEntries(zip: AdmZip): EpubTextEntries {
  const zipEntries = zip.getEntries();
  if (zipEntries.length > MAX_EPUB_ENTRIES) {
    throw new EpubArchiveLimitError(
      `EPUB contains too many files (maximum ${MAX_EPUB_ENTRIES.toLocaleString()}).`,
    );
  }

  const entries: EpubTextEntries = {};
  let declaredTextBytes = 0;
  let extractedTextBytes = 0;

  for (const entry of zipEntries) {
    if (entry.isDirectory || !isTextEntry(entry.entryName)) continue;

    const { size, compressedSize } = entry.header;
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(compressedSize) || compressedSize < 0) {
      throw new Error("EPUB contains an invalid file size.");
    }

    if (size > MAX_EPUB_TEXT_ENTRY_BYTES) {
      throw new EpubArchiveLimitError("An EPUB text file exceeds the 20 MiB safety limit.");
    }

    if (size > 1024 * 1024 && size / Math.max(compressedSize, 1) > MAX_TEXT_COMPRESSION_RATIO) {
      throw new EpubArchiveLimitError("EPUB text has an unusually high compression ratio.");
    }

    declaredTextBytes += size;
    if (declaredTextBytes > MAX_EPUB_TOTAL_TEXT_BYTES) {
      throw new EpubArchiveLimitError("EPUB text exceeds the 80 MiB safety limit.");
    }

    try {
      const data = entry.getData();
      extractedTextBytes += data.byteLength;
      if (extractedTextBytes > MAX_EPUB_TOTAL_TEXT_BYTES) {
        throw new EpubArchiveLimitError("EPUB text exceeds the 80 MiB safety limit.");
      }
      if (data.byteLength > MAX_EPUB_TEXT_ENTRY_BYTES) {
        throw new EpubArchiveLimitError("An EPUB text file exceeds the 20 MiB safety limit.");
      }
      entries[entry.entryName] = data.toString("utf8");
    } catch (error) {
      if (error instanceof EpubArchiveLimitError) throw error;
      // Ignore unreadable optional entries and let the caller report a useful error.
    }
  }

  return entries;
}
