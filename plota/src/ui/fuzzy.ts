/** Subsequence fuzzy matching, kept free of every other import so panels,
 * the asset library and the node tests can all share one scorer. */
/** Subsequence fuzzy match; returns a score (higher is better) or -1. */
export function fuzzyScore(needle: string, hay: string): number {
  const q = needle.trim().toLowerCase();
  if (!q) return 0;
  const h = hay.toLowerCase();
  const direct = h.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - hay.length * 0.1;
  let i = 0;
  let score = 0;
  let streak = 0;
  for (let j = 0; j < h.length && i < q.length; j++) {
    if (h[j] === q[i]) {
      streak += 1;
      score += 6 + streak * 2 + (j === 0 || h[j - 1] === ' ' ? 6 : 0);
      i += 1;
    } else {
      streak = 0;
    }
  }
  return i === q.length ? score - hay.length * 0.05 : -1;
}
