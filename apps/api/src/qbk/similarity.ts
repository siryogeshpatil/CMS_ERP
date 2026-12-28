/**
 * Near-duplicate questions: how alike two question texts are, from 0 to 1, as the Dice coefficient of
 * their character trigrams after the duplicate rule's normalising (lower case, punctuation dropped,
 * spaces collapsed). Small edits ("the capital city of India" for "the capital of India") stay high;
 * different questions on the same topic fall well below the warning level.
 */
export const SIMILAR_AT = 0.85;

export const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The trigrams of each word, padded so short words and word edges count. */
export function trigrams(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of normalise(text).split(' ').filter(Boolean)) {
    const w = `  ${word} `;
    for (let i = 0; i + 3 <= w.length; i++) {
      const g = [...w].slice(i, i + 3).join('');
      out.set(g, (out.get(g) ?? 0) + 1);
    }
  }
  return out;
}

export function similarity(a: Map<string, number> | string, b: Map<string, number> | string): number {
  const x = typeof a === 'string' ? trigrams(a) : a;
  const y = typeof b === 'string' ? trigrams(b) : b;
  let total = 0;
  let shared = 0;
  for (const n of x.values()) total += n;
  for (const [g, n] of y) {
    total += n;
    shared += Math.min(n, x.get(g) ?? 0);
  }
  return total ? (2 * shared) / total : 0;
}

/** The candidates at least SIMILAR_AT alike to the text, most alike first. */
export function mostSimilar<T extends { body: string }>(text: string, candidates: T[], limit = 5): (T & { similarity: number })[] {
  const t = trigrams(text);
  return candidates
    .map((c) => ({ ...c, similarity: Math.round(similarity(t, c.body) * 100) / 100 }))
    .filter((c) => c.similarity >= SIMILAR_AT)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}
