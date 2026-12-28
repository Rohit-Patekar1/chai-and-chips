import {
  HoldemHand, HoldemAction, TeenPattiHand, TPAction, evaluateBest, evaluateTeenPattiVariant, newDeck, Card,
} from '@cc/engine';

const rand = Math.random;

export const BOT_NAMES = [
  'Arjun', 'Meera', 'Kabir', 'Zoya', 'Vikram', 'Anaya', 'Rohan', 'Ishita', 'Dev', 'Tara',
  'Neel', 'Priya', 'Samar', 'Leela', 'Aarav', 'Nisha', 'Yash', 'Kavya', 'Omar', 'Riya',
];

/** Monte Carlo equity of `hole` against `opponents` random hands given a partial board. */
export function holdemEquity(hole: Card[], board: Card[], opponents: number, trials = 220): number {
  const known = new Set([...hole, ...board]);
  const rest = newDeck().filter((c) => !known.has(c));
  let score = 0;
  for (let t = 0; t < trials; t++) {
    // partial Fisher–Yates for the cards we need
    const need = (5 - board.length) + opponents * 2;
    const deck = rest.slice();
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rand() * (deck.length - i));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const fullBoard = [...board, ...deck.slice(0, 5 - board.length)];
    const mine = evaluateBest([...hole, ...fullBoard]).score;
    let best = true; let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const off = 5 - board.length + o * 2;
      const s = evaluateBest([deck[off], deck[off + 1], ...fullBoard]).score;
      if (s > mine) { best = false; break; }
      if (s === mine) ties++;
    }
    if (best) score += ties ? 1 / (ties + 1) : 1;
  }
  return score / trials;
}

export function holdemBotAction(hand: HoldemHand, id: string): HoldemAction {
  const legal = hand.legalActions(id);
  if (!legal) return { type: 'fold' };
  const me = hand.player(id)!;
  const opponents = hand.players.filter((p) => p.id !== id && !p.folded).length;
  const eq = holdemEquity(me.hole, hand.board, Math.max(1, opponents));
  const pot = hand.pot;
  const toCall = legal.callAmount;
  const potOdds = toCall / (pot + toCall || 1);
  const r = rand();
  const raiseTo = (fraction: number) => {
    const target = hand.currentBet + Math.max(hand.minRaise, Math.round((pot * fraction) / hand.bb) * hand.bb);
    return Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, target));
  };
  // Strong: build the pot.
  if (legal.raise && eq > 0.72 / Math.sqrt(opponents) + 0.1 && r < 0.75) return { type: 'raise', amount: raiseTo(r < 0.3 ? 1 : 0.6) };
  if (legal.raise && eq > 0.5 && toCall === 0 && r < 0.4) return { type: 'raise', amount: raiseTo(0.5) };
  if (legal.check) {
    if (legal.raise && r < 0.06) return { type: 'raise', amount: raiseTo(0.5) }; // small bluff
    return { type: 'check' };
  }
  if (eq >= potOdds + 0.04 || (toCall <= hand.bb && eq > 0.25)) return { type: 'call' };
  if (r < 0.04 && legal.raise) return { type: 'raise', amount: raiseTo(0.7) };
  return { type: 'fold' };
}

/** Every 3-card hand's value in a mode, sorted, built once per mode (and per joker rank). */
const tpSorted = new Map<string, number[]>();
/** Fraction of all 3-card hands this hand beats or ties, in the hand's mode. */
export function teenPattiPercentile(cards: Card[], hand?: TeenPattiHand): number {
  const variant = hand?.variant ?? 'classic';
  const jokerCard = hand?.jokerCard ?? null;
  const key = variant === 'joker' && jokerCard ? `joker:${jokerCard[0]}` : variant;
  let sorted = tpSorted.get(key);
  if (!sorted) {
    const d = newDeck(); const all: number[] = [];
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++)
      all.push(evaluateTeenPattiVariant([d[a], d[b], d[c]], { variant, jokerCard }).score);
    sorted = all.sort((x, y) => x - y);
    tpSorted.set(key, sorted);
  }
  const s = evaluateTeenPattiVariant(cards, { variant, jokerCard }).score;
  let lo = 0; let hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= s) lo = mid + 1; else hi = mid; }
  return lo / sorted.length;
}

/** Whether a blind bot decides to look at its cards on this turn. */
export function teenPattiBotWantsToSee(hand: TeenPattiHand, id: string): boolean {
  const me = hand.player(id)!;
  if (me.seen) return false;
  const grown = hand.stake / hand.boot;
  return grown >= 4 || rand() < 0.35;
}

export function teenPattiBotAction(hand: TeenPattiHand, id: string): TPAction {
  const legal = hand.legalActions(id);
  if (!legal) return { type: 'pack' };
  const me = hand.player(id)!;
  const opps = hand.active().length - 1;
  const r = rand();
  if (!me.seen) {
    // Blind play: mostly keep going, sometimes double.
    if (legal.raise && r < 0.25) return { type: 'raise' };
    return { type: 'chaal' };
  }
  const pct = teenPattiPercentile(me.cards, hand);
  const win = Math.pow(pct, opps);
  if (legal.show && (pct > 0.8 || (pct > 0.6 && r < 0.4))) return { type: 'show' };
  if (legal.raise && win > 0.55 && r < 0.6) return { type: 'raise' };
  if (win > 0.3 || pct > 0.7) return { type: 'chaal' };
  if (legal.sideshow && pct > 0.45 && r < 0.4) return { type: 'sideshow' };
  if (legal.show && pct > 0.5) return { type: 'show' };
  if (r < 0.1) return { type: 'chaal' }; // occasional bluff
  return { type: 'pack' };
}

export function teenPattiBotAcceptsSideShow(hand: TeenPattiHand, id: string): boolean {
  const me = hand.player(id)!;
  return teenPattiPercentile(me.cards, hand) > 0.55;
}
