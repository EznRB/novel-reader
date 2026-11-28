export type EpubTextEntries = Record<string, string>;

export type EpubMetadata = {
  title: string;
  author: string;
  spineHrefs: string[];
};

export type ParsedChapter = {
  chapterNumber: number;
  title: string | null;
  content: string;
};

const CHAPTER_HEADING_PATTERN =
  /(?:^|\n)\s*(Chapter\s+\d+[^\r\n]*|Cap[íi]tulo\s+\d+[^\r\n]*|\d+\.\s+[^\r\n]{0,80})/gi;

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
  };

  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : _;
    })
    .replace(/&#(\d+);?/g, (_, decimal: string) => {
      const codePoint = Number.parseInt(decimal, 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : _;
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (entity, name: string) => named[name.toLowerCase()] ?? entity);
}

function readXmlAttribute(tag: string, attribute: string): string | null {
  const escapedAttribute = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`\\b${escapedAttribute}\\s*=\\s*(['"])([\\s\\S]*?)\\1`, "i"));
  return match?.[2] ? decodeEntities(match[2]) : null;
}

function readXmlElementText(xml: string, elementName: string): string | null {
  const match = xml.match(
    new RegExp(`<(?:(?:[A-Za-z_][\\w.-]*):)?${elementName}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${elementName}>`, "i"),
  );
  if (!match?.[1]) return null;

  return decodeEntities(match[1].replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeZipPath(path: string): string {
  let decodedPath = path.replace(/\\/g, "/");
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    // Keep the original path when an EPUB contains an invalid percent escape.
  }

  const segments: string[] = [];
  for (const segment of decodedPath.replace(/^\/+/, "").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

function resolveHref(baseDir: string, href: string): string {
  const withoutFragment = decodeEntities(href).split(/[?#]/, 1)[0] ?? "";
  return normalizeZipPath(`${baseDir}/${withoutFragment}`);
}

function entryKeyForPath(entries: EpubTextEntries, targetPath: string): string | undefined {
  const normalizedTarget = normalizeZipPath(targetPath);
  const targetLower = normalizedTarget.toLowerCase();

  return Object.keys(entries).find((key) => {
    const normalizedKey = normalizeZipPath(key);
    return normalizedKey === normalizedTarget || normalizedKey.toLowerCase() === targetLower;
  });
}

export function findEpubOpfPath(entries: EpubTextEntries): string | undefined {
  const containerKey = Object.keys(entries).find((key) =>
    normalizeZipPath(key).toLowerCase().endsWith("meta-inf/container.xml"),
  );

  if (containerKey) {
    const rootfileTag = entries[containerKey].match(/<rootfile\b[^>]*>/i)?.[0];
    const fullPath = rootfileTag ? readXmlAttribute(rootfileTag, "full-path") : null;
    if (fullPath) {
      const opfKey = entryKeyForPath(entries, fullPath);
      if (opfKey) return opfKey;
    }
  }

  return Object.keys(entries).find((key) => key.toLowerCase().endsWith(".opf"));
}

export function parseOpf(opfXml: string): EpubMetadata {
  const title = readXmlElementText(opfXml, "title") || "Unknown Title";
  const author = readXmlElementText(opfXml, "creator") || "";
  const manifest = new Map<string, string>();
  const manifestSection = opfXml.match(/<manifest\b[^>]*>([\s\S]*?)<\/manifest>/i)?.[1] ?? "";

  for (const itemTag of manifestSection.matchAll(/<item\b[^>]*>/gi)) {
    const id = readXmlAttribute(itemTag[0], "id");
    const href = readXmlAttribute(itemTag[0], "href");
    if (id && href) manifest.set(id, href);
  }

  const spineHrefs: string[] = [];
  const spineSection = opfXml.match(/<spine\b[^>]*>([\s\S]*?)<\/spine>/i)?.[1] ?? "";
  for (const itemrefTag of spineSection.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = readXmlAttribute(itemrefTag[0], "idref");
    const href = idref ? manifest.get(idref) : undefined;
    if (href) spineHrefs.push(href);
  }

  return { title, author, spineHrefs };
}

export function resolveEpubEntryKey(
  entries: EpubTextEntries,
  opfPath: string,
  href: string,
): string | undefined {
  const normalizedOpfPath = normalizeZipPath(opfPath);
  const opfDir = normalizedOpfPath.includes("/")
    ? normalizedOpfPath.slice(0, normalizedOpfPath.lastIndexOf("/") + 1)
    : "";

  return entryKeyForPath(entries, resolveHref(opfDir, href));
}

export function sortEpubPathsNaturally(paths: string[]): string[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...paths].sort((a, b) => collator.compare(a, b));
}

export function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|h[1-6]|li|tr)>/gi, "\n\n")
      .replace(/<\/(?:div|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitIntoWordChunks(content: string): ParsedChapter[] {
  const words = content.split(/\s+/).filter(Boolean);
  const chunkSize = 2000;
  const chapters: ParsedChapter[] = [];

  for (let index = 0; index < words.length; index += chunkSize) {
    chapters.push({
      chapterNumber: chapters.length + 1,
      title: null,
      content: words.slice(index, index + chunkSize).join(" "),
    });
  }

  return chapters.length ? chapters : [{ chapterNumber: 1, title: null, content }];
}

export function parseChapters(content: string): ParsedChapter[] {
  const matches = [...content.matchAll(CHAPTER_HEADING_PATTERN)];
  if (matches.length < 2) return splitIntoWordChunks(content);

  const chapters: ParsedChapter[] = [];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index ?? content.length : content.length;
    const chapterContent = content.slice(start, end).trim();
    if (chapterContent.length > 10) {
      chapters.push({
        chapterNumber: chapters.length + 1,
        title: match[1].trim() || null,
        content: chapterContent,
      });
    }
  }

  return chapters.length ? chapters : splitIntoWordChunks(content);
}

function parseSpineDocument(document: string): ParsedChapter {
  const heading = document.match(/^\s*(Chapter\s+\d+[^\r\n]*|Cap[íi]tulo\s+\d+[^\r\n]*|\d+\.\s+[^\r\n]{0,80})/i);
  const content = heading ? document.slice(heading[0].length).trim() : document;
  return {
    chapterNumber: 0,
    title: heading?.[1]?.trim() || null,
    content: content || document,
  };
}

export function parseEpubChapters(textChunks: string[]): ParsedChapter[] {
  const nonEmptyChunks = textChunks.map((text) => text.trim()).filter((text) => text.length > 10);
  if (!nonEmptyChunks.length) return [];

  const combined = nonEmptyChunks.join("\n\n");
  const headingCount = [...combined.matchAll(CHAPTER_HEADING_PATTERN)].length;

  // Most EPUBs put one chapter per XHTML document. Preserve the OPF spine
  // boundaries when headings are absent instead of collapsing the entire book.
  if (nonEmptyChunks.length > 1 && headingCount < 2) {
    return nonEmptyChunks.map(parseSpineDocument).map((chapter, index) => ({
      ...chapter,
      chapterNumber: index + 1,
    }));
  }

  return parseChapters(combined);
}

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}