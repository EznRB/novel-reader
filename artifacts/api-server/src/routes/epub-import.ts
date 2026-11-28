import { Router, type IRouter } from "express";
import multer from "multer";
import AdmZip from "adm-zip";
import { db, booksTable, chaptersTable, readingProgressTable } from "@workspace/db";
import { logger } from "../lib/logger";
import {
  countWords,
  findEpubOpfPath,
  parseEpubChapters,
  parseOpf,
  resolveEpubEntryKey,
  sortEpubPathsNaturally,
  stripHtml,
} from "../lib/epub-parser";
import {
  EpubArchiveLimitError,
  readEpubTextEntries,
} from "../lib/epub-archive";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

// POST /books/epub-meta — lightweight: returns just title + author from EPUB, no DB writes
router.post("/books/epub-meta", upload.single("epub"), (req, res): void => {
  try {
    if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }

     const zip = new AdmZip(req.file.buffer);
     const entries = readEpubTextEntries(zip);
     const opfPath = findEpubOpfPath(entries);
     const opfContent = opfPath ? entries[opfPath] : undefined;
     const metadata = opfContent ? parseOpf(opfContent) : null;

    res.json({
       title: metadata?.title === "Unknown Title" ? "" : metadata?.title ?? "",
       author: metadata?.author ?? "",
    });
  } catch (err) {
    if (err instanceof EpubArchiveLimitError) {
      res.status(413).json({ error: err.message });
      return;
    }
    logger.error({ err }, "EPUB meta read failed");
    res.status(500).json({ error: "Failed to read EPUB metadata" });
  }
});

// POST /books/import-epub
// Multipart fields: epub (file), title? (text), author? (text), tags? (text, comma-separated)
router.post("/books/import-epub", upload.single("epub"), async (req, res): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

     const zip = new AdmZip(req.file.buffer);
     const entries = readEpubTextEntries(zip);
     const opfPath = findEpubOpfPath(entries);

    if (!opfPath || !entries[opfPath]) {
      res.status(422).json({ error: "Could not find OPF file in EPUB" });
      return;
    }

     const { title: epubTitle, author: epubAuthor, spineHrefs } = parseOpf(entries[opfPath]);
    const textChunks: string[] = [];

     for (const href of spineHrefs) {
       const entryKey = resolveEpubEntryKey(entries, opfPath, href);
      if (entryKey && entries[entryKey]) {
        const text = stripHtml(entries[entryKey]);
        if (text.trim().length > 20) textChunks.push(text);
      }
    }

    // Fallback: all HTML files sorted by name
    if (textChunks.length === 0) {
       const htmlKeys = sortEpubPathsNaturally(
         Object.keys(entries).filter((k) => /\.(?:html?|xhtml)$/i.test(k)),
       );
      for (const key of htmlKeys) {
        const text = stripHtml(entries[key]);
        if (text.trim().length > 20) textChunks.push(text);
      }
    }

     if (!textChunks.length) {
      res.status(422).json({ error: "Could not extract text from EPUB" });
      return;
    }

    // Use caller-supplied title/author if provided (from form fields)
    const titleOverride = (req.body as Record<string, string>)?.title?.trim();
    const authorOverride = (req.body as Record<string, string>)?.author?.trim();
    const tagsRaw = (req.body as Record<string, string>)?.tags?.trim();
    const descriptionOverride = (req.body as Record<string, string>)?.description?.trim() || null;

    const finalTitle = titleOverride || epubTitle;
    const finalAuthor = authorOverride || epubAuthor || null;
    const finalTags: string[] = tagsRaw ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean) : [];

    // Parse into chapters and create book directly in DB
     const chapters = parseEpubChapters(textChunks);
    const totalWords = chapters.reduce((sum, c) => sum + countWords(c.content), 0);

    const book = await db.transaction(async (tx) => {
      const [createdBook] = await tx
        .insert(booksTable)
        .values({
          title: finalTitle,
          author: finalAuthor,
          description: descriptionOverride,
          totalChapters: chapters.length,
          totalWords,
          tags: finalTags,
          isFavorite: false,
          ownerId: req.dbUser!.id,
        })
        .returning();

      if (!createdBook) throw new Error("Book insert returned no row");

      // Insert chapters in batches to avoid hitting query size limits.
      const BATCH = 50;
      const chapterRows = chapters.map((c) => ({
        bookId: createdBook.id,
        chapterNumber: c.chapterNumber,
        title: c.title,
        content: c.content,
        wordCount: countWords(c.content),
      }));
      for (let i = 0; i < chapterRows.length; i += BATCH) {
        await tx.insert(chaptersTable).values(chapterRows.slice(i, i + BATCH));
      }

      await tx.insert(readingProgressTable).values({
        bookId: createdBook.id,
        currentChapter: 1,
        characterPosition: 0,
        lastReadAt: new Date(),
      });

      return createdBook;
    });

    logger.info({ bookId: book.id, chapters: chapters.length, words: totalWords }, "EPUB imported");

    res.status(201).json({
      bookId: book.id,
      title: finalTitle,
      author: finalAuthor,
      chapterCount: chapters.length,
      wordCount: totalWords,
    });
  } catch (err) {
    if (err instanceof EpubArchiveLimitError) {
      res.status(413).json({ error: err.message });
      return;
    }
    logger.error({ err }, "EPUB import failed");
    res.status(500).json({ error: "Failed to parse or import EPUB file" });
  }
});

export default router;
