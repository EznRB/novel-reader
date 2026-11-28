import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findEpubOpfPath,
  parseChapters,
  parseEpubChapters,
  parseOpf,
  resolveEpubEntryKey,
  sortEpubPathsNaturally,
  stripHtml,
} from "./epub-parser.ts";

describe("EPUB parser", () => {
  it("finds the OPF through container.xml with encoded paths", () => {
    const entries = {
      "META-INF/container.xml":
        "<container><rootfiles><rootfile full-path='OPS/text%2Fbook.opf'/></rootfiles></container>",
      "OPS/text/book.opf": "<package/>",
    };

    assert.equal(findEpubOpfPath(entries), "OPS/text/book.opf");
  });

  it("preserves the manifest and spine order regardless of attribute order or quote style", () => {
    const opf = `
      <package>
        <metadata>
          <dc:title>Livro &amp; Um</dc:title>
          <dc:creator>Autora</dc:creator>
        </metadata>
        <manifest>
          <item href='chapter-20.xhtml' id='chapter-two' media-type='application/xhtml+xml'/>
          <item media-type="application/xhtml+xml" id="chapter-one" href="chapter-100.xhtml"/>
          <item id='chapter-three' href='../chapter-3.xhtml' media-type='application/xhtml+xml'/>
        </manifest>
        <spine>
          <itemref idref='chapter-one'/>
          <itemref idref="chapter-three"/>
          <itemref idref='chapter-two'/>
        </spine>
      </package>
    `;

    const metadata = parseOpf(opf);

    assert.equal(metadata.title, "Livro & Um");
    assert.equal(metadata.author, "Autora");
    assert.deepEqual(metadata.spineHrefs, [
      "chapter-100.xhtml",
      "../chapter-3.xhtml",
      "chapter-20.xhtml",
    ]);
  });

  it("resolves relative, case-insensitive and URL-encoded spine paths", () => {
    const entries = {
      "OPS/text/book.opf": "",
      "OPS/text/Chapter 100.xhtml": "",
      "OPS/Chapter 3.xhtml": "",
      "OPS/text/chapter-20.xhtml": "",
    };

    assert.equal(
      resolveEpubEntryKey(entries, "OPS/text/book.opf", "Chapter%20100.xhtml#part-1"),
      "OPS/text/Chapter 100.xhtml",
    );
    assert.equal(
      resolveEpubEntryKey(entries, "OPS/text/book.opf", "../CHAPTER%203.xhtml"),
      "OPS/Chapter 3.xhtml",
    );
    assert.equal(
      resolveEpubEntryKey(entries, "OPS/text/book.opf", "chapter-20.xhtml"),
      "OPS/text/chapter-20.xhtml",
    );
  });

  it("extracts readable XHTML text and decodes common entities", () => {
    const html = `
      <html><head><style>.hidden { display: none }</style></head>
      <body>
        <h1>Chapter 1</h1>
        <p>A &amp; B&nbsp;— texto.</p>
        <script>throw new Error("ignore")</script>
        <p>&#xC7; &lt;ok&gt;</p>
      </body></html>
    `;

    assert.equal(stripHtml(html), "Chapter 1\n\nA & B — texto.\n\nÇ <ok>");
  });

  it("keeps one chapter per spine document when documents have no headings", () => {
    const chapters = parseEpubChapters([
      "First document with enough text to be retained.",
      "Second document with enough text to be retained.",
    ]);

    assert.deepEqual(
      chapters.map(({ chapterNumber, content }) => ({ chapterNumber, content })),
      [
        { chapterNumber: 1, content: "First document with enough text to be retained." },
        { chapterNumber: 2, content: "Second document with enough text to be retained." },
      ],
    );
  });

  it("splits multiple headings inside one XHTML document", () => {
    const chapters = parseChapters(
      "Chapter 1 — Beginning\nThe first chapter has content.\n\nChapter 2 — Return\nThe second chapter has content.",
    );

    assert.deepEqual(
      chapters.map(({ chapterNumber, title, content }) => ({ chapterNumber, title, content })),
      [
        {
          chapterNumber: 1,
          title: "Chapter 1 — Beginning",
          content: "The first chapter has content.",
        },
        {
          chapterNumber: 2,
          title: "Chapter 2 — Return",
          content: "The second chapter has content.",
        },
      ],
    );
  });

  it("uses natural numeric ordering for fallback document names", () => {
    assert.deepEqual(
      sortEpubPathsNaturally(["chapter-100.xhtml", "chapter-20.xhtml", "chapter-3.xhtml"]),
      ["chapter-3.xhtml", "chapter-20.xhtml", "chapter-100.xhtml"],
    );
  });
});