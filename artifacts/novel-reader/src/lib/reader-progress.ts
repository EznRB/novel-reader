export function getSentenceOffsets(text: string, sentences: string[]): number[] {
  let cursor = 0;
  return sentences.map((sentence) => {
    const offset = text.indexOf(sentence, cursor);
    if (offset < 0) return cursor;
    cursor = offset + sentence.length;
    return offset;
  });
}

export function findSentenceAtPosition(offsets: number[], sentences: string[], position: number): number {
  if (position <= 0 || !sentences.length) return 0;
  for (let i = 0; i < offsets.length; i++) {
    if (position < offsets[i] + sentences[i].length) return i;
  }
  return sentences.length - 1;
}
