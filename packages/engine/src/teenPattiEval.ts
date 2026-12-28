import { Card, rankOf, suitOf, newDeck } from './cards';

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

/**
 * Game modes, chosen when a private table starts:
 * - classic: the ranking above.
 * - muflis: lowball. The whole ranking turns over, so the weakest classic hand wins (5-3-2 of mixed suits is best, a trail of aces worst).
 * - ak47: every Ace, King, Four and Seven is wild (a joker that stands for any card).
 * - joker: one card is turned face up after the deal, and every card of its rank is wild.
 */
export type TeenPattiVariant = 'classic' | 'muflis' | 'ak47' | 'joker';
export const TEEN_PATTI_VARIANTS: TeenPattiVariant[] = ['classic', 'muflis', 'ak47', 'joker'];
export const TEEN_PATTI_VARIANT_NAMES: Record<TeenPattiVariant, string> = {
  classic: 'Classic', muflis: 'Muflis', ak47: 'AK47', joker: 'Joker',
};

export interface TeenPattiValueOpts { variant?: TeenPattiVariant; jokerCard?: Card | null }

/** The ranks that are wild in this mode (rank numbers, 2..14). */
export function wildRanks(o: TeenPattiValueOpts = {}): number[] {
  if (o.variant === 'ak47') return [14, 13, 4, 7];
  if (o.variant === 'joker' && o.jokerCard) return [rankOf(o.jokerCard)];
  return [];
}

const MAX_CLASSIC = evaluateTeenPatti(['As', 'Ad', 'Ah']).score;
const ALL_CARDS = newDeck();

/**
 * A hand's value under a mode. A higher score always wins, whatever the mode.
 * Wild cards stand for whichever card makes the hand best; `as` shows what they became.
 */
export function evaluateTeenPattiVariant(cards: Card[], o: TeenPattiValueOpts = {}): TeenPattiHandValue & { wild: number; as: Card[] } {
  if (cards.length !== 3) throw new Error('Teen Patti hands have 3 cards');
  if (o.variant === 'muflis') {
    const v = evaluateTeenPatti(cards);
    return { ...v, score: MAX_CLASSIC - v.score, wild: 0, as: cards.slice() };
  }
  const wild = wildRanks(o);
  const fixed = cards.filter((c) => !wild.includes(rankOf(c)));
  const k = 3 - fixed.length;
  if (k === 0) return { ...evaluateTeenPatti(cards), wild: 0, as: cards.slice() };
  let best: TeenPattiHandValue;
  if (k === 3) best = evaluateTeenPatti(['As', 'Ah', 'Ad']);
  else if (k === 2) {
    // Two wild cards copy the third: a trail, the top category.
    const r = fixed[0][0];
    best = evaluateTeenPatti([fixed[0], ...['s', 'h', 'd', 'c'].filter((x) => x !== fixed[0][1]).slice(0, 2).map((x) => r + x)]);
  } else {
    best = evaluateTeenPatti(['2s', '3h', '5d']);
    for (const c of ALL_CARDS) {
      const v = evaluateTeenPatti([...fixed, c]);
      if (v.score > best.score) best = v;
    }
  }
  return { ...best, name: `${best.name} (wild)`, cards: cards.slice(), wild: k, as: best.cards };
}
