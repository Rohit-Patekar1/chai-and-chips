import { Card, rankOf, suitOf } from './cards';

export const TEEN_PATTI_CATEGORIES = [
  'High Card', 'Pair', 'Color', 'Sequence', 'Pure Sequence', 'Trail',
] as const;

export interface TeenPattiHandValue {
  score: number;
  category: number;
  name: string;
  cards: Card[];
}

/**
 * Teen Patti 3-card ranking (highest first):
 * Trail (three of a kind) > Pure Sequence (straight flush) > Sequence > Color (flush) > Pair > High Card.
 * Sequences: A-K-Q is the highest, A-2-3 second highest, then K-Q-J down to 4-3-2.
 */
export function evaluateTeenPatti(cards: Card[]): TeenPattiHandValue {
  if (cards.length !== 3) throw new Error('Teen Patti hands have 3 cards');
  const r = cards.map(rankOf).sort((a, b) => b - a);
  const flush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const trail = r[0] === r[1] && r[1] === r[2];
  const isAKQ = r[0] === 14 && r[1] === 13 && r[2] === 12;
  const isA23 = r[0] === 14 && r[1] === 3 && r[2] === 2;
  const consecutive = r[0] - 1 === r[1] && r[1] - 1 === r[2];
  const seq = consecutive || isA23;
  const seqValue = isAKQ ? 15 : isA23 ? 14 : r[0];

  let cat: number; let tb: number[];
  if (trail) { cat = 5; tb = [r[0]]; }
  else if (seq && flush) { cat = 4; tb = [seqValue]; }
  else if (seq) { cat = 3; tb = [seqValue]; }
  else if (flush) { cat = 2; tb = r; }
  else if (r[0] === r[1] || r[1] === r[2]) {
    cat = 1;
    const pair = r[1];
    const kicker = r[0] === r[1] ? r[2] : r[0];
    tb = [pair, kicker];
  } else { cat = 0; tb = r; }
  let score = cat;
  for (let i = 0; i < 3; i++) score = score * 16 + (tb[i] ?? 0);
  return { score, category: cat, name: TEEN_PATTI_CATEGORIES[cat], cards: cards.slice() };
}
