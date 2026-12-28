import { Card, shuffledDeck, RandInt, secureRandInt } from './cards';
import { evaluateBest } from './pokerEval';

export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'done';

export interface SeatInput { id: string; seat: number; stack: number }

export interface HoldemConfig {
  smallBlind: number;
  bigBlind: number;
  /** Seat number of the dealer button for this hand. Must be one of the players' seats. */
  buttonSeat: number;
  players: SeatInput[];
  /** Optional preset deck (tests). Cards are dealt from the front. */
  deck?: Card[];
  rand?: RandInt;
}

export interface HoldemPlayer {
  id: string;
  seat: number;
  /** Chips behind (not yet committed). */
  stack: number;
  startStack: number;
  /** Chips committed on the current street. */
  bet: number;
  /** Chips committed in the whole hand. */
  total: number;
  folded: boolean;
  allIn: boolean;
  acted: boolean;
  /** The table bet level when this player last acted (for re-raise rights). */
  lastLevel: number;
  hole: Card[];
}

export type HoldemActionType = 'fold' | 'check' | 'call' | 'raise' | 'allin';
export interface HoldemAction { type: HoldemActionType; /** For raise: the total street bet to raise to. */ amount?: number }

export interface HoldemLegal {
  fold: boolean;
  check: boolean;
  call: boolean;
  callAmount: number;
  raise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export interface Pot { amount: number; eligible: string[] }

export interface PotResult { amount: number; eligible: string[]; winners: string[]; handName?: string }

export interface HoldemResult {
  /** chips won per player id (gross, includes own returned chips). */
  payouts: Record<string, number>;
  /** stack change per player for the hand. */
  net: Record<string, number>;
  pots: PotResult[];
  showdown: boolean;
  /** Revealed hands at showdown: id -> { cards, handName, best } */
  revealed: Record<string, { cards: Card[]; handName: string; best: Card[] }>;
}

export interface HoldemLogEntry { street: Street; id: string; type: string; amount?: number; to?: number }

export class HoldemHand {
  readonly sb: number;
  readonly bb: number;
  readonly players: HoldemPlayer[];
  readonly buttonIndex: number;
  street: Street = 'preflop';
  board: Card[] = [];
  currentBet = 0;
  minRaise: number;
  /** index into players of the player whose turn it is, -1 when nobody. */
  toAct = -1;
  result: HoldemResult | null = null;
  log: HoldemLogEntry[] = [];
  sbIndex: number;
  bbIndex: number;
  private deck: Card[];

  /** Everything needed to carry this hand on after a server restart, deck included. Keep it server-side only. */
  toState(): Record<string, unknown> { return JSON.parse(JSON.stringify(this)); }

  /** Rebuild a hand saved with toState(); play continues exactly where it stopped. */
  static fromState(state: Record<string, unknown>): HoldemHand {
    const h = Object.create(HoldemHand.prototype) as HoldemHand;
    Object.assign(h, JSON.parse(JSON.stringify(state)));
    return h;
  }

  constructor(cfg: HoldemConfig) {
    if (cfg.players.length < 2) throw new Error('Need at least 2 players');
    if (!(cfg.smallBlind > 0 && cfg.bigBlind >= cfg.smallBlind)) throw new Error('Bad blinds');
    const sorted = cfg.players.slice().sort((a, b) => a.seat - b.seat);
    if (new Set(sorted.map((p) => p.seat)).size !== sorted.length) throw new Error('Duplicate seats');
    if (new Set(sorted.map((p) => p.id)).size !== sorted.length) throw new Error('Duplicate ids');
    for (const p of sorted) if (!(Number.isInteger(p.stack) && p.stack > 0)) throw new Error('Every player needs chips');
    this.sb = cfg.smallBlind;
    this.bb = cfg.bigBlind;
    this.minRaise = cfg.bigBlind;
    this.players = sorted.map((p) => ({
      id: p.id, seat: p.seat, stack: p.stack, startStack: p.stack, bet: 0, total: 0,
      folded: false, allIn: false, acted: false, lastLevel: 0, hole: [],
    }));
    this.buttonIndex = this.players.findIndex((p) => p.seat === cfg.buttonSeat);
    if (this.buttonIndex < 0) throw new Error('Button must be on an occupied seat');
    this.deck = cfg.deck ? cfg.deck.slice() : shuffledDeck(cfg.rand ?? secureRandInt);

    const n = this.players.length;
    if (n === 2) { this.sbIndex = this.buttonIndex; this.bbIndex = (this.buttonIndex + 1) % n; }
    else { this.sbIndex = (this.buttonIndex + 1) % n; this.bbIndex = (this.buttonIndex + 2) % n; }

    // Deal two cards each, starting left of the button.
    for (let round = 0; round < 2; round++)
      for (let k = 1; k <= n; k++) this.players[(this.buttonIndex + k) % n].hole.push(this.draw());

    this.post(this.sbIndex, this.sb, 'sb');
    this.post(this.bbIndex, this.bb, 'bb');
    this.currentBet = this.bb;

    // First to act preflop: heads-up the button/SB, otherwise left of the BB.
    this.toAct = this.nextToAct(this.bbIndex);
    this.afterAction();
  }

  private draw(): Card {
    const c = this.deck.shift();
    if (!c) throw new Error('Deck exhausted');
    return c;
  }

  private post(i: number, amount: number, type: string) {
    const p = this.players[i];
    const amt = Math.min(amount, p.stack);
    p.stack -= amt; p.bet += amt; p.total += amt;
    if (p.stack === 0) p.allIn = true;
    this.log.push({ street: 'preflop', id: p.id, type, amount: amt });
  }

  get pot(): number { return this.players.reduce((s, p) => s + p.total, 0); }

  get isOver(): boolean { return this.street === 'done'; }

  private live(): HoldemPlayer[] { return this.players.filter((p) => !p.folded); }

  private canAct(p: HoldemPlayer) { return !p.folded && !p.allIn; }

  private needsToAct(p: HoldemPlayer) { return this.canAct(p) && (!p.acted || p.bet < this.currentBet); }

  /** Next player after index `from` (exclusive) who still needs to act, or -1. */
  private nextToAct(from: number): number {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k) % n;
      if (this.needsToAct(this.players[i])) return i;
    }
    return -1;
  }

  currentPlayer(): HoldemPlayer | null { return this.toAct >= 0 ? this.players[this.toAct] : null; }

  player(id: string): HoldemPlayer | undefined { return this.players.find((p) => p.id === id); }

  legalActions(id: string): HoldemLegal | null {
    const p = this.currentPlayer();
    if (!p || p.id !== id || this.isOver) return null;
    const toCall = Math.max(0, this.currentBet - p.bet);
    const othersCanAct = this.players.some((o) => o !== p && this.canAct(o));
    const reopened = !p.acted || this.currentBet - p.lastLevel >= this.minRaise;
    const maxRaiseTo = p.bet + p.stack;
    const minRaiseTo = this.currentBet === 0 ? Math.min(this.bb, maxRaiseTo) : this.currentBet + this.minRaise;
    const canRaise = p.stack > toCall && reopened && othersCanAct;
    return {
      fold: true,
      check: toCall === 0,
      call: toCall > 0,
      callAmount: Math.min(toCall, p.stack),
      raise: canRaise,
      minRaiseTo: canRaise ? Math.min(minRaiseTo, maxRaiseTo) : 0,
      maxRaiseTo: canRaise ? maxRaiseTo : 0,
    };
  }

  act(id: string, action: HoldemAction): void {
    const legal = this.legalActions(id);
    if (!legal) throw new Error('Not your turn');
    const p = this.players[this.toAct];
    let type = action.type;
    if (type === 'allin') {
      // Translate all-in into the matching call or raise.
      if (legal.raise) { action = { type: 'raise', amount: legal.maxRaiseTo }; type = 'raise'; }
      else if (legal.call) type = 'call';
      else if (legal.check) type = 'check';
      else throw new Error('Cannot go all-in');
    }
    switch (type) {
      case 'fold':
        p.folded = true;
        this.log.push({ street: this.street, id, type: 'fold' });
        break;
      case 'check':
        if (!legal.check) throw new Error('Cannot check');
        this.log.push({ street: this.street, id, type: 'check' });
        break;
      case 'call': {
        if (!legal.call) throw new Error('Nothing to call');
        const amt = legal.callAmount;
        p.stack -= amt; p.bet += amt; p.total += amt;
        if (p.stack === 0) p.allIn = true;
        this.log.push({ street: this.street, id, type: 'call', amount: amt });
        break;
      }
      case 'raise': {
        if (!legal.raise) throw new Error('Cannot raise');
        const to = action.amount;
        if (typeof to !== 'number' || !Number.isInteger(to)) throw new Error('Raise needs a whole amount');
        if (to > legal.maxRaiseTo) throw new Error('Not enough chips');
        if (to < legal.minRaiseTo && to !== legal.maxRaiseTo) throw new Error(`Minimum raise is to ${legal.minRaiseTo}`);
        if (to <= this.currentBet) throw new Error('Raise must be above the current bet');
        const add = to - p.bet;
        const increment = to - this.currentBet;
        p.stack -= add; p.bet = to; p.total += add;
        if (p.stack === 0) p.allIn = true;
        if (increment >= this.minRaise) this.minRaise = increment; // full raise reopens betting
        this.currentBet = to;
        this.log.push({ street: this.street, id, type: this.currentBetWasZero(to, increment) ? 'bet' : 'raise', amount: add, to });
        break;
      }
      default:
        throw new Error('Unknown action');
    }
    p.acted = true;
    p.lastLevel = this.currentBet;
    this.toAct = this.nextToAct(this.toAct);
    this.afterAction();
  }

  private currentBetWasZero(to: number, increment: number) { return to === increment; }

  /** Act for a player who ran out of time: check if possible, otherwise fold. */
  timeout(id: string): void {
    const legal = this.legalActions(id);
    if (!legal) return;
    this.act(id, { type: legal.check ? 'check' : 'fold' });
  }

  private afterAction() {
    if (this.isOver) return;
    const live = this.live();
    if (live.length === 1) { this.finish(false); return; }
    if (this.toAct >= 0) return; // betting continues
    // Betting round complete.
    const ableToAct = live.filter((p) => !p.allIn);
    if (ableToAct.length <= 1) {
      // Nobody (or only one player) can still bet: run the board out.
      while (this.board.length < 5) this.board.push(this.draw());
      this.finish(true);
      return;
    }
    this.nextStreet();
  }

  private nextStreet() {
    for (const p of this.players) { p.bet = 0; p.acted = false; p.lastLevel = 0; }
    this.currentBet = 0;
    this.minRaise = this.bb;
    if (this.street === 'preflop') { this.street = 'flop'; this.board.push(this.draw(), this.draw(), this.draw()); }
    else if (this.street === 'flop') { this.street = 'turn'; this.board.push(this.draw()); }
    else if (this.street === 'turn') { this.street = 'river'; this.board.push(this.draw()); }
    else { this.finish(true); return; }
    this.toAct = this.nextToAct(this.buttonIndex);
    this.afterAction();
  }

  /** Builds main and side pots from what each player put in. */
  buildPots(): Pot[] {
    const live = this.live();
    const levels = [...new Set(live.map((p) => p.total))].filter((x) => x > 0).sort((a, b) => a - b);
    const pots: Pot[] = [];
    let prev = 0;
    for (const lvl of levels) {
      let amount = 0;
      for (const p of this.players) amount += Math.max(0, Math.min(p.total, lvl) - prev);
      const eligible = live.filter((p) => p.total >= lvl).map((p) => p.id);
      if (amount > 0) pots.push({ amount, eligible });
      prev = lvl;
    }
    // Chips folded players put in above every live level (rare) join the top pot.
    let extra = 0;
    for (const p of this.players) extra += Math.max(0, p.total - prev);
    if (extra > 0) {
      if (pots.length) pots[pots.length - 1].amount += extra;
      else pots.push({ amount: extra, eligible: live.map((p) => p.id) });
    }
    return pots;
  }

  /** Player order for odd chips: first seat left of the button, going round. */
  private oddChipOrder(): string[] {
    const n = this.players.length;
    const out: string[] = [];
    for (let k = 1; k <= n; k++) out.push(this.players[(this.buttonIndex + k) % n].id);
    return out;
  }

  private finish(showdown: boolean) {
    this.toAct = -1;
    const payouts: Record<string, number> = {};
    for (const p of this.players) payouts[p.id] = 0;
    const revealed: HoldemResult['revealed'] = {};
    const potResults: PotResult[] = [];
    const pots = this.buildPots();
    const live = this.live();
    const order = this.oddChipOrder();

    if (!showdown) {
      const w = live[0];
      const amount = this.pot;
      payouts[w.id] += amount;
      potResults.push({ amount, eligible: [w.id], winners: [w.id] });
    } else {
      const values = new Map<string, ReturnType<typeof evaluateBest>>();
      for (const p of live) {
        const v = evaluateBest([...p.hole, ...this.board]);
        values.set(p.id, v);
        revealed[p.id] = { cards: p.hole.slice(), handName: v.name, best: v.cards };
      }
      for (const pot of pots) {
        let best = -1; let winners: string[] = [];
        for (const id of pot.eligible) {
          const s = values.get(id)!.score;
          if (s > best) { best = s; winners = [id]; } else if (s === best) winners.push(id);
        }
        winners.sort((a, b) => order.indexOf(a) - order.indexOf(b));
        const share = Math.floor(pot.amount / winners.length);
        let rem = pot.amount - share * winners.length;
        for (const w of winners) { payouts[w] += share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; }
        potResults.push({ amount: pot.amount, eligible: pot.eligible, winners,
          handName: pot.eligible.length > 1 ? values.get(winners[0])!.name : undefined });
      }
      // A single live player who was never called still "shows down" only if others are live.
    }
    const net: Record<string, number> = {};
    for (const p of this.players) {
      p.stack += payouts[p.id];
      net[p.id] = p.stack - p.startStack;
    }
    this.street = 'done';
    this.result = { payouts, net, pots: potResults, showdown, revealed };
    this.log.push({ street: 'done', id: '', type: 'end' });
  }
}
