export function resolveSafeChapterLimit(
  totalChapters: number,
  savedChapter: number | null | undefined,
  requestedChapter?: number | null,
): number {
  const total = Number.isFinite(totalChapters)
    ? Math.max(1, Math.floor(totalChapters))
    : 1;
  const saved = savedChapter != null && Number.isFinite(savedChapter)
    ? Math.max(1, Math.floor(savedChapter))
    : 1;
  const maximumVisibleChapter = Math.min(total, saved);

  if (requestedChapter == null || !Number.isFinite(requestedChapter)) {
    return maximumVisibleChapter;
  }

  return Math.max(1, Math.min(maximumVisibleChapter, Math.floor(requestedChapter)));
}
