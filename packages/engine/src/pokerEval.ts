import { Card, rankOf, suitOf } from './cards';

export const POKER_CATEGORIES = [
  'High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush',
] as const;

export interface PokerHandValue {
  /** Comparable score: higher is better, equal means a tie. */
  score: number;
  category: number;
  name: string;
  /** The five cards that make the hand. */
  cards: Card[];
}

function encode(cat: number, kickers: number[]): number {
  let s = cat;
  for (let i = 0; i < 5; i++) s = s * 16 + (kickers[i] ?? 0);
  return s;
}

/** Highest straight top card among distinct ranks (desc), or 0. Handles A-2-3-4-5. */
function straightTop(ranksDesc: number[]): number {
  const set = new Set(ranksDesc);
  if (set.has(14)) set.add(1);
  for (let top = 14; top >= 5; top--) {
    let ok = true;
    for (let k = 0; k < 5; k++) if (!set.has(top - k)) { ok = false; break; }
    if (ok) return top;
  }
  return 0;
}

export function evaluate5(cards: Card[]): PokerHandValue {
  if (cards.length !== 5) throw new Error('evaluate5 needs 5 cards');
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const flush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const distinct = [...new Set(ranks)];
  const sTop = distinct.length === 5 ? straightTop(distinct) : 0;

  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  // groups sorted by count desc, then rank desc
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const gRanks = groups.map((g) => g[0]);

  let cat: number; let kick: number[];
  if (sTop && flush) { cat = 8; kick = [sTop]; }
  else if (groups[0][1] === 4) { cat = 7; kick = gRanks; }
  else if (groups[0][1] === 3 && groups[1][1] === 2) { cat = 6; kick = gRanks; }
  else if (flush) { cat = 5; kick = ranks; }
  else if (sTop) { cat = 4; kick = [sTop]; }
  else if (groups[0][1] === 3) { cat = 3; kick = gRanks; }
  else if (groups[0][1] === 2 && groups[1][1] === 2) { cat = 2; kick = gRanks; }
  else if (groups[0][1] === 2) { cat = 1; kick = gRanks; }
  else { cat = 0; kick = ranks; }
  return { score: encode(cat, kick), category: cat, name: POKER_CATEGORIES[cat], cards: cards.slice() };
}

/** Best 5-card hand from 5..7 cards. */
export function evaluateBest(cards: Card[]): PokerHandValue {
  if (cards.length < 5 || cards.length > 7) throw new Error('evaluateBest needs 5-7 cards');
  let best: PokerHandValue | null = null;
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++)
    for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const v = evaluate5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (!best || v.score > best.score) best = v;
    }
  return best!;
}
