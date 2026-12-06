// Fuzzy matching for pickers: the letters of a query in order, not
// necessarily next to each other, as an editor's file finder matches. Of
// every way the letters fit, the best one is kept: letters that follow each
// other score most, a letter at the start of a word scores more, and a gap
// between letters costs a little more the longer it is.

export type Match = { score: number; indices: number[] };

const BOUNDARY = /[\s\-_/.:([]/;

/** What a letter of the query earns where it lands. */
const LETTER = 1;
const WORD_START = 10;
const TEXT_START = 5;
const NEXT_TO_LAST = 12;
/** What a gap costs: once, and then for each letter it skips. */
const GAP = 3;
const GAP_EACH = 0.5;
/** What each letter before the first match costs. */
const LEAD_EACH = 0.25;

/** Whether the query's letters are in the text in order at all. */
function inOrder(q: string, t: string): boolean {
  let at = 0;
  for (const ch of q) {
    at = t.indexOf(ch, at);
    if (at === -1) return false;
    at++;
  }
  return true;
}

/** Where `query` matches `text`, and how well, or null when it does not.
 *  The case is ignored. */
export function fuzzyMatch(query: string, text: string): Match | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return { score: 0, indices: [] };
  if (!inOrder(q, t)) return null;

  const n = t.length;
  const m = q.length;
  const bonus = (j: number) =>
    LETTER + (j === 0 || BOUNDARY.test(t[j - 1]) ? WORD_START : 0) + (j === 0 ? TEXT_START : 0);
  // best[i][j]: the best score with letter i of the query at j; from[i][j]
  // the place of letter i - 1 in that best way
  const best: Float64Array[] = [];
  const from: Int32Array[] = [];
  for (let i = 0; i < m; i++) {
    const row = new Float64Array(n).fill(-Infinity);
    const back = new Int32Array(n).fill(-1);
    // the best earlier place for letter i - 1 with a gap before j, kept as
    // its score plus GAP_EACH for each place, so that one pass finds it
    let far = -Infinity;
    let farAt = -1;
    for (let j = 0; j < n; j++) {
      if (i > 0 && j >= 2) {
        const k = j - 2;
        const prev = best[i - 1][k];
        if (prev !== -Infinity && prev + GAP_EACH * k > far) {
          far = prev + GAP_EACH * k;
          farAt = k;
        }
      }
      if (t[j] !== q[i]) continue;
      if (i === 0) {
        row[j] = bonus(j) - LEAD_EACH * j;
        continue;
      }
      const next = j >= 1 ? best[i - 1][j - 1] + NEXT_TO_LAST : -Infinity;
      const gap = far === -Infinity ? -Infinity : far - GAP_EACH * (j - 1) - GAP;
      if (next === -Infinity && gap === -Infinity) continue;
      if (next >= gap) {
        row[j] = next + bonus(j);
        back[j] = j - 1;
      } else {
        row[j] = gap + bonus(j);
        back[j] = farAt;
      }
    }
    best.push(row);
    from.push(back);
  }

  let end = -1;
  let score = -Infinity;
  best[m - 1].forEach((s, j) => {
    if (s > score) {
      score = s;
      end = j;
    }
  });
  if (end === -1) return null;
  const indices: number[] = [];
  for (let i = m - 1, j = end; i >= 0; i--) {
    indices.unshift(j);
    j = from[i][j];
  }
  return { score, indices };
}

/** Where the words of `query`, split at spaces, each match `text`, in any
 *  order, and how well together; null when one does not. */
export function matchWords(query: string, text: string): Match | null {
  const words = query.split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, indices: [] };
  let score = 0;
  const marked = new Set<number>();
  for (const word of words) {
    const found = fuzzyMatch(word, text);
    if (!found) return null;
    score += found.score;
    for (const i of found.indices) marked.add(i);
  }
  return { score, indices: [...marked].sort((a, b) => a - b) };
}
