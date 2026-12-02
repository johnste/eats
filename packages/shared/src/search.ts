/** More words than this is a sentence, not a search; the rest are dropped. */
const MAX_WORDS = 6;

/**
 * The words a food search has to find, each somewhere in a food's name or
 * brand: trimmed, so "Lin " is "Lin", split on any run of space, and with
 * repeats dropped -- "glass glass" asks for nothing "glass" does not.
 */
export function searchWords(query: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const w of query.trim().split(/\s+/)) {
    const key = w.toLowerCase();
    if (!w || seen.has(key)) continue;
    seen.add(key);
    words.push(w);
  }
  return words.slice(0, MAX_WORDS);
}
