/** A card is a 2-char string: rank (23456789TJQKA) + suit (s h d c), e.g. "As", "Td". */
export type Card = string;
export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export function rankOf(c: Card): number {
  const r = RANKS.indexOf(c[0]);
  if (r < 0) throw new Error(`Bad card ${c}`);
  return r + 2; // 2..14
}
export function suitOf(c: Card): string {
  if (!SUITS.includes(c[1])) throw new Error(`Bad card ${c}`);
  return c[1];
}

export function newDeck(): Card[] {
  const d: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}

export type RandInt = (maxExclusive: number) => number;
/**
 * Cryptographically secure, unbiased integer in [0, max) using Web Crypto
 * (available in browsers and in Node 19+ as globalThis.crypto).
 */
export const secureRandInt: RandInt = (max) => {
  if (!Number.isInteger(max) || max <= 0 || max > 2 ** 32) throw new Error('Bad range');
  const buf = new Uint32Array(1);
  const limit = Math.floor(2 ** 32 / max) * max; // reject the biased tail
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
};

/** Fisher–Yates shuffle, in place copy. */
export function shuffle(cards: Card[], rand: RandInt = secureRandInt): Card[] {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function shuffledDeck(rand: RandInt = secureRandInt): Card[] {
  return shuffle(newDeck(), rand);
}

/** Validate a list of cards: well-formed and no duplicates. */
export function assertCards(cards: Card[]): void {
  const seen = new Set<string>();
  for (const c of cards) {
    rankOf(c); suitOf(c);
    if (seen.has(c)) throw new Error(`Duplicate card ${c}`);
    seen.add(c);
  }
}
