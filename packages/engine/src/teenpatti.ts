import { Card, shuffledDeck, RandInt, secureRandInt } from './cards';
import { evaluateTeenPattiVariant, TeenPattiHandValue, TeenPattiVariant } from './teenPattiEval';

/**
 * Teen Patti rules used here (a common Indian table variant):
 * - Every player puts the boot into the pot and gets 3 cards face down. Everyone starts "blind".
 * - The stake starts at the boot. A blind player bets 1x or 2x the stake; a seen player (chaal) bets 2x or 4x.
 *   A blind bet of B sets the stake to B; a seen bet of C sets the stake to C/2. The stake is capped at the chaal limit.
 * - Show: only when two players are left. It costs the player's minimum bet; the better hand wins, a tie splits the pot.
 * - Side show: a seen player may ask the previous seen player to compare cards privately (costs the minimum seen bet).
 *   If accepted, the lower hand packs; on a tie the player who asked packs. Not allowed with only two players left.
 * - When the pot reaches the pot limit, all remaining players show and the best hand wins.
 * - A player may see their cards at any time, and pack (fold) on their turn.
 */
export interface TeenPattiConfig {
  boot: number;
  /** Maximum stake (blind bet). Seen bets are at most twice this. */
  chaalLimit: number;
  potLimit: number;
  dealerSeat: number;
  players: { id: string; seat: number; stack: number }[];
  deck?: Card[];
  rand?: RandInt;
  /** Game mode; classic when left out. */
  variant?: TeenPattiVariant;
}

/** Smallest stack that can never run out of chips inside one hand. */
export function teenPattiMinStack(boot: number, chaalLimit: number, potLimit: number): number {
  return potLimit + 2 * chaalLimit + boot;
}

export interface TPPlayer {
  id: string;
  seat: number;
  stack: number;
  startStack: number;
  total: number;
  seen: boolean;
  packed: boolean;
  cards: Card[];
}

export type TPActionType = 'pack' | 'chaal' | 'raise' | 'show' | 'sideshow';
export interface TPAction { type: TPActionType }

export interface TPLegal {
  pack: boolean;
  chaal: boolean; chaalAmount: number;
  raise: boolean; raiseAmount: number;
  show: boolean; showAmount: number;
  sideshow: boolean; sideshowAmount: number; sideshowTarget: string | null;
}

export interface TPResult {
  winners: string[];
  payouts: Record<string, number>;
  net: Record<string, number>;
  reason: 'fold' | 'show' | 'potlimit';
  revealed: Record<string, { cards: Card[]; handName: string }>;
}

export interface TPLogEntry { id: string; type: string; amount?: number; blind?: boolean; target?: string; accepted?: boolean; loser?: string }

export class TeenPattiHand {
  readonly boot: number;
  readonly chaalLimit: number;
  readonly potLimit: number;
  readonly players: TPPlayer[];
  readonly dealerIndex: number;
  stake: number;
  toAct = -1;
  /** A side show waiting for the target's answer. */
  pendingSideShow: { from: string; to: string } | null = null;
  /** Result of the most recent side show, for display. */
  lastSideShow: { from: string; to: string; accepted: boolean; loser?: string } | null = null;
  result: TPResult | null = null;
  log: TPLogEntry[] = [];
  readonly variant: TeenPattiVariant = 'classic';
  /** Joker mode: the card turned face up; every card of its rank is wild. */
  readonly jokerCard: Card | null = null;

  /** Everything needed to carry this hand on after a server restart, deck included. Keep it server-side only. */
  toState(): Record<string, unknown> { return JSON.parse(JSON.stringify(this)); }

  /** Rebuild a hand saved with toState(); play continues exactly where it stopped. */
  static fromState(state: Record<string, unknown>): TeenPattiHand {
    const h = Object.create(TeenPattiHand.prototype) as TeenPattiHand;
    Object.assign(h, JSON.parse(JSON.stringify(state)));
    return h;
  }

  constructor(cfg: TeenPattiConfig) {
    if (cfg.players.length < 2) throw new Error('Need at least 2 players');
    if (cfg.players.length > 17) throw new Error('Too many players for one deck');
    if (!(cfg.boot > 0 && cfg.chaalLimit >= cfg.boot && cfg.potLimit > cfg.boot)) throw new Error('Bad limits');
    const sorted = cfg.players.slice().sort((a, b) => a.seat - b.seat);
    if (new Set(sorted.map((p) => p.seat)).size !== sorted.length) throw new Error('Duplicate seats');
    if (new Set(sorted.map((p) => p.id)).size !== sorted.length) throw new Error('Duplicate ids');
    const minStack = teenPattiMinStack(cfg.boot, cfg.chaalLimit, cfg.potLimit);
    for (const p of sorted) if (!(Number.isInteger(p.stack) && p.stack >= minStack)) throw new Error(`Each player needs at least ${minStack} chips`);
    this.boot = cfg.boot; this.chaalLimit = cfg.chaalLimit; this.potLimit = cfg.potLimit;
    this.stake = cfg.boot;
    this.players = sorted.map((p) => ({ id: p.id, seat: p.seat, stack: p.stack, startStack: p.stack, total: 0, seen: false, packed: false, cards: [] }));
    this.dealerIndex = this.players.findIndex((p) => p.seat === cfg.dealerSeat);
    if (this.dealerIndex < 0) throw new Error('Dealer must be on an occupied seat');
    const deck = cfg.deck ? cfg.deck.slice() : shuffledDeck(cfg.rand ?? secureRandInt);
    const n = this.players.length;
    for (let r = 0; r < 3; r++) for (let k = 1; k <= n; k++) {
      const c = deck.shift(); if (!c) throw new Error('Deck exhausted');
      this.players[(this.dealerIndex + k) % n].cards.push(c);
    }
    this.variant = cfg.variant ?? 'classic';
    if (this.variant === 'joker') {
      const j = deck.shift(); if (!j) throw new Error('Deck exhausted');
      this.jokerCard = j;
    }
    for (const p of this.players) this.put(p, this.boot, 'boot');
    this.toAct = (this.dealerIndex + 1) % n;
  }

  /** A hand's value in this table's mode (higher wins). */
  value(cards: Card[]): TeenPattiHandValue { return evaluateTeenPattiVariant(cards, { variant: this.variant, jokerCard: this.jokerCard }); }

  get pot(): number { return this.players.reduce((s, p) => s + p.total, 0); }
  get isOver(): boolean { return this.result !== null; }
  active(): TPPlayer[] { return this.players.filter((p) => !p.packed); }
  player(id: string) { return this.players.find((p) => p.id === id); }
  currentPlayer(): TPPlayer | null { return this.toAct >= 0 ? this.players[this.toAct] : null; }

  private put(p: TPPlayer, amount: number, type: string, extra: Partial<TPLogEntry> = {}) {
    if (amount > p.stack) throw new Error('Not enough chips'); // cannot happen with the minimum stack rule
    p.stack -= amount; p.total += amount;
    this.log.push({ id: p.id, type, amount, ...extra });
  }

  minBet(p: TPPlayer) { return p.seen ? 2 * this.stake : this.stake; }
  maxBet(p: TPPlayer) { const blindMax = Math.min(2 * this.stake, this.chaalLimit); return p.seen ? 2 * blindMax : blindMax; }

  private nextActiveIndex(from: number): number {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) { const i = (from + k) % n; if (!this.players[i].packed) return i; }
    return -1;
  }
  private prevActiveIndex(from: number): number {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) { const i = (from - k + n) % n; if (!this.players[i].packed) return i; }
    return -1;
  }

  /** Who a side show from this player would go to (the previous active player), if allowed. */
  sideShowTarget(p: TPPlayer): TPPlayer | null {
    const i = this.players.indexOf(p);
    const prev = this.players[this.prevActiveIndex(i)];
    if (!prev || prev === p) return null;
    return prev;
  }

  legalActions(id: string): TPLegal | null {
    const p = this.currentPlayer();
    if (!p || p.id !== id || this.isOver || this.pendingSideShow) return null;
    const min = this.minBet(p); const max = this.maxBet(p);
    const activeCount = this.active().length;
    const target = this.sideShowTarget(p);
    const canSide = p.seen && activeCount > 2 && !!target && target.seen;
    return {
      pack: true,
      chaal: true, chaalAmount: min,
      raise: max > min, raiseAmount: max,
      show: activeCount === 2, showAmount: min,
      sideshow: canSide, sideshowAmount: min, sideshowTarget: canSide ? target!.id : null,
    };
  }

  /** A player looks at their cards (allowed any time while in the hand). */
  see(id: string) {
    const p = this.player(id);
    if (!p || p.packed || this.isOver) throw new Error('Cannot see cards now');
    if (p.seen) return;
    p.seen = true;
    this.log.push({ id, type: 'see' });
  }

  act(id: string, action: TPAction) {
    const legal = this.legalActions(id);
    if (!legal) throw new Error('Not your turn');
    const i = this.toAct;
    const p = this.players[i];
    switch (action.type) {
      case 'pack':
        p.packed = true;
        this.log.push({ id, type: 'pack' });
        this.advance(i);
        return;
      case 'chaal':
      case 'raise': {
        const amt = action.type === 'raise' ? legal.raiseAmount : legal.chaalAmount;
        if (action.type === 'raise' && !legal.raise) throw new Error('Cannot raise');
        this.put(p, amt, action.type, { blind: !p.seen });
        this.stake = p.seen ? amt / 2 : amt;
        if (this.pot >= this.potLimit) { this.showdown(this.active(), 'potlimit'); return; }
        this.advance(i);
        return;
      }
      case 'show': {
        if (!legal.show) throw new Error('Show needs exactly two players');
        this.put(p, legal.showAmount, 'show', { blind: !p.seen });
        this.showdown(this.active(), 'show');
        return;
      }
      case 'sideshow': {
        if (!legal.sideshow || !legal.sideshowTarget) throw new Error('Side show not allowed');
        this.put(p, legal.sideshowAmount, 'sideshow', { target: legal.sideshowTarget });
        this.stake = legal.sideshowAmount / 2;
        this.pendingSideShow = { from: id, to: legal.sideshowTarget };
        if (this.pot >= this.potLimit) { this.pendingSideShow = null; this.showdown(this.active(), 'potlimit'); }
        return;
      }
      default:
        throw new Error('Unknown action');
    }
  }

  /** The asked player accepts or denies a side show. */
  answerSideShow(id: string, accept: boolean) {
    const ss = this.pendingSideShow;
    if (!ss || ss.to !== id) throw new Error('No side show for you');
    this.pendingSideShow = null;
    const from = this.player(ss.from)!; const to = this.player(ss.to)!;
    const fromIndex = this.players.indexOf(from);
    if (!accept) {
      this.lastSideShow = { from: from.id, to: to.id, accepted: false };
      this.log.push({ id, type: 'sideshow-deny', target: from.id, accepted: false });
      this.advance(fromIndex);
      return;
    }
    const a = this.value(from.cards).score; const b = this.value(to.cards).score;
    const loser = a > b ? to : from; // tie: the player who asked packs
    loser.packed = true;
    this.lastSideShow = { from: from.id, to: to.id, accepted: true, loser: loser.id };
    this.log.push({ id, type: 'sideshow-accept', target: from.id, accepted: true, loser: loser.id });
    this.advance(fromIndex);
  }

  /** Time ran out: pack the player to act, or deny a waiting side show. */
  timeout() {
    if (this.isOver) return;
    if (this.pendingSideShow) { this.answerSideShow(this.pendingSideShow.to, false); return; }
    const p = this.currentPlayer();
    if (p) this.act(p.id, { type: 'pack' });
  }

  private advance(fromIndex: number) {
    const active = this.active();
    if (active.length === 1) { this.finish([active[0]], 'fold', {}); return; }
    this.toAct = this.nextActiveIndex(fromIndex);
  }

  private showdown(players: TPPlayer[], reason: 'show' | 'potlimit') {
    const vals = new Map<string, TeenPattiHandValue>();
    const revealed: TPResult['revealed'] = {};
    for (const p of players) {
      const v = this.value(p.cards); vals.set(p.id, v);
      revealed[p.id] = { cards: p.cards.slice(), handName: v.name };
    }
    let best = -1; let winners: TPPlayer[] = [];
    for (const p of players) {
      const s = vals.get(p.id)!.score;
      if (s > best) { best = s; winners = [p]; } else if (s === best) winners.push(p);
    }
    this.finish(winners, reason, revealed);
  }

  private finish(winners: TPPlayer[], reason: TPResult['reason'], revealed: TPResult['revealed']) {
    this.toAct = -1;
    const pot = this.pot;
    const n = this.players.length;
    const order: string[] = [];
    for (let k = 1; k <= n; k++) order.push(this.players[(this.dealerIndex + k) % n].id);
    winners.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const payouts: Record<string, number> = {};
    for (const p of this.players) payouts[p.id] = 0;
    const share = Math.floor(pot / winners.length);
    let rem = pot - share * winners.length;
    for (const w of winners) { payouts[w.id] = share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; }
    const net: Record<string, number> = {};
    for (const p of this.players) { p.stack += payouts[p.id]; net[p.id] = p.stack - p.startStack; }
    this.result = { winners: winners.map((w) => w.id), payouts, net, reason, revealed };
    this.log.push({ id: '', type: 'end' });
  }
}
