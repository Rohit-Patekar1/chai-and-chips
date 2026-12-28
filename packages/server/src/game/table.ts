import {
  HoldemHand, TeenPattiHand, HoldemAction, TPAction, teenPattiMinStack, Card, TeenPattiVariant,
} from '@cc/engine';
import {
  BOT_NAMES, holdemBotAction, teenPattiBotAction, teenPattiBotAcceptsSideShow, teenPattiBotWantsToSee,
} from './bots';

export type GameKind = 'holdem' | 'teenpatti';

export class TableError extends Error {}

export interface TableSettings {
  id: string;
  name: string;
  game: GameKind;
  maxSeats: number;
  isPrivate: boolean;
  code?: string;
  ownerId?: string;
  /** How many bots may fill empty seats while at least one person is seated. 0 = never. */
  bots: number;
  smallBlind?: number;
  bigBlind?: number;
  boot?: number;
  chaalLimit?: number;
  potLimit?: number;
  /** Teen Patti mode: classic, muflis (lowest wins), ak47 or joker. Classic when left out. */
  variant?: TeenPattiVariant;
  minBuyIn: number;
  maxBuyIn: number;
}

export interface TableTimings {
  turnSeconds: number;
  sideShowSeconds: number;
  betweenHandsMs: number;
  disconnectGraceMs: number;
  botThinkMinMs: number;
  botThinkMaxMs: number;
  botsEnabled: boolean;
}

/** What the table needs from the outside world. Kept small so tests can fake it. */
export interface TableEnv {
  sit(userId: string, tableId: string, buyIn: number): Promise<void>;
  topUp(userId: string, amount: number): Promise<void>;
  cashOut(userId: string, stack: number, tableId: string): Promise<void>;
  /** Save a finished hand, and in the same transaction the table's saved state right after it. */
  recordHand(h: {
    tableId: string; tableName: string; game: string; startedAt: Date; pot: number; summary: unknown;
    players: { userId: string; net: number; won: boolean; stackAfter: number }[];
  }, saved: SavedState): Promise<string | null>;
  /** Save the whole table so a restart can carry on from here. Older versions never overwrite newer ones. */
  saveState(saved: SavedState): Promise<void>;
  /** Forget the saved table (it closed for good). */
  deleteState(tableId: string): Promise<void>;
  /** Send this user their personal view of the table. */
  emitView(userId: string, view: TableView): void;
  /** Send this user a one-off table event (an emoji reaction). */
  emitEvent(userId: string, event: string, data: unknown): void;
  /** Wallet or seat changed for this user. */
  walletChanged(userId: string): void;
  /** Table list summary changed. */
  changed(table: Table): void;
  /** The user is no longer seated here. */
  released(userId: string): void;
  log(msg: string): void;
}

export interface Seat {
  seat: number;
  userId: string;
  name: string;
  avatar: number;
  isBot: boolean;
  stack: number;
  sittingOut: boolean;
  connected: boolean;
  missedTurns: number;
  leaving: boolean;
  disconnectedAt: number | null;
  pendingTopUp: number;
  lastAction: { type: string; amount?: number; at: number } | null;
  /** Buy back in automatically, up to the original buy-in, when chips run below what the table needs. */
  autoTopUp: boolean;
  buyInTarget: number;
}

/** A table as saved in the database, enough to carry on after a restart. Holds the deck, so it never goes to players. */
export interface SavedState { tableId: string; version: number; state: TableSnapshot }

export interface TableSnapshot {
  v: 1;
  settings: TableSettings;
  seats: (Seat | null)[];
  hand: null | { kind: GameKind; state: Record<string, unknown> };
  handNo: number;
  handStartedAt: string;
  dealerSeat: number;
  phase: TableView['phase'];
  result: TableView['result'];
  chat: ChatMessage[];
  peeks: [string, string[]][];
  botCounter: number;
  lastActivity: number;
}

export interface ChatMessage { name: string; text: string; at: number; system?: boolean }

export interface SeatView {
  seat: number; userId: string; name: string; avatar: number; isBot: boolean; stack: number;
  sittingOut: boolean; connected: boolean; leaving: boolean;
  inHand: boolean; folded: boolean; allIn: boolean; seen: boolean;
  bet: number; total: number; cards: Card[] | null; cardCount: number; isTurn: boolean;
  lastAction: Seat['lastAction']; handName: string | null; isDealer: boolean; isSB: boolean; isBB: boolean;
}

export interface TableView {
  id: string; name: string; game: GameKind; isPrivate: boolean; code: string | null;
  settings: Omit<TableSettings, 'id' | 'name' | 'game' | 'isPrivate' | 'code' | 'ownerId'> & { turnSeconds: number; minStack: number };
  serverNow: number;
  handNo: number;
  phase: 'waiting' | 'playing' | 'result';
  seats: (SeatView | null)[];
  hand: null | {
    street: string; board: Card[]; pot: number; currentBet: number; minRaise: number; stake: number;
    toActSeat: number | null; deadline: number | null; turnMs: number;
    pendingSideShow: { fromSeat: number; toSeat: number } | null;
    lastSideShow: { fromSeat: number; toSeat: number; accepted: boolean; loserSeat: number | null } | null;
    /** Joker mode: the face-up card whose rank is wild. */
    joker: Card | null;
  };
  you: {
    userId: string; seat: number | null; sittingOut: boolean; pendingTopUp: number; autoTopUp: boolean;
    holdem: ReturnType<HoldemHand['legalActions']> | null;
    teenpatti: ReturnType<TeenPattiHand['legalActions']> | null;
    canSee: boolean; sideShowAsk: { fromSeat: number; name: string } | null;
  };
  result: null | {
    winners: { seat: number; name: string; amount: number; handName: string | null }[];
    revealed: Record<number, { cards: Card[]; handName: string }>;
    reason: string;
  };
  chat: ChatMessage[];
}

const SEAT_TIMEOUTS_BEFORE_SIT_OUT = 2;
/** The emoji reactions players can send at the table. */
export const REACTIONS = ['👏', '😂', '😮', '😎', '🔥', '🙏', '😡', '☕'];

export class Table {
  readonly s: TableSettings;
  private seats: (Seat | null)[];
  private watchers = new Set<string>();
  private hand: HoldemHand | TeenPattiHand | null = null;
  private handNo = 0;
  private handStartedAt = new Date();
  private dealerSeat = -1;
  private turnSeq = 0;
  private deadline: number | null = null;
  private turnMs = 0;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private phase: TableView['phase'] = 'waiting';
  private result: TableView['result'] = null;
  private chat: ChatMessage[] = [];
  /** Teen Patti side shows let both players see each other's cards. */
  private peeks = new Map<string, Set<string>>();
  private queue: Promise<unknown> = Promise.resolve();
  private botCounter = 0;
  private closed = false;
  private closedMessage = 'This table has closed';
  /** Saved-state version; each save gets the next one. */
  private version = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** Saves run one after another so the newest state is always the one left in the database. */
  private persistChain: Promise<unknown> = Promise.resolve();
  lastActivity = Date.now();

  constructor(settings: TableSettings, private readonly t: TableTimings, private readonly env: TableEnv) {
    this.s = settings;
    this.seats = new Array(settings.maxSeats).fill(null);
  }

  get minStack(): number {
    return this.s.game === 'teenpatti' ? teenPattiMinStack(this.s.boot!, this.s.chaalLimit!, this.s.potLimit!) : 1;
  }

  // ---------- serialised entry points ----------

  /** Run table work one call at a time so async database writes never interleave. */
  private run<T>(fn: () => Promise<T> | T): Promise<T> {
    const p = this.queue.then(async () => {
      if (this.closed) throw new TableError(this.closedMessage);
      try { return await fn(); }
      finally { while (this.pending.length) await this.pending.shift(); }
    });
    this.queue = p.catch(() => undefined);
    return p;
  }
  /** Work started inside a queued call (saving a finished hand) that must finish before the next call runs. */
  private pending: Promise<unknown>[] = [];

  watch(userId: string) { this.watchers.add(userId); this.lastActivity = Date.now(); this.sendTo(userId); }
  unwatch(userId: string) { this.watchers.delete(userId); }

  get handInProgress() { return !!this.hand && !this.hand.isOver; }

  hasUser(userId: string) { return this.seats.some((x) => x?.userId === userId); }
  seatOf(userId: string) { return this.seats.find((x) => x?.userId === userId)?.seat ?? null; }
  humans() { return this.seats.filter((x) => x && !x.isBot) as Seat[]; }
  players() { return this.seats.filter(Boolean) as Seat[]; }
  canSeeTable(userId: string) { return this.watchers.has(userId) || this.hasUser(userId); }

  sit(user: { id: string; username: string; avatar: number }, seatNo: number, buyIn: number) {
    return this.run(async () => {
      if (!Number.isInteger(seatNo) || seatNo < 0 || seatNo >= this.s.maxSeats) throw new TableError('Pick a seat at this table');
      if (!Number.isInteger(buyIn) || buyIn < this.s.minBuyIn || buyIn > this.s.maxBuyIn)
        throw new TableError(`Buy-in must be between ${this.s.minBuyIn} and ${this.s.maxBuyIn}`);
      if (this.hasUser(user.id)) throw new TableError('You are already seated here');
      let target = this.seats[seatNo];
      if (target && target.isBot) {
        // People take priority over bots: the bot gives up the seat (after the hand if it is playing).
        if (this.inHand(target.userId)) throw new TableError('That seat frees up after this hand');
        this.removeSeat(target);
        target = null;
      }
      if (target) throw new TableError('That seat is taken');
      await this.env.sit(user.id, this.s.id, buyIn);
      this.seats[seatNo] = {
        seat: seatNo, userId: user.id, name: user.username, avatar: user.avatar, isBot: false, stack: buyIn,
        sittingOut: false, connected: true, missedTurns: 0, leaving: false, disconnectedAt: null, pendingTopUp: 0, lastAction: null,
        autoTopUp: true, buyInTarget: buyIn,
      };
      this.watchers.add(user.id);
      this.system(`${user.username} sat down`);
      this.env.walletChanged(user.id);
      this.balanceBots();
      this.broadcast();
      this.maybeScheduleStart();
    });
  }

  /** Stand up. If the player is in the hand they fold now (or on their turn) and leave when it ends. */
  leave(userId: string) {
    return this.run(async () => {
      const seat = this.findSeat(userId);
      if (!seat) return;
      if (this.inHand(userId)) {
        // Chips in play stay at the table until the hand ends; then the seat cashes out.
        seat.leaving = true;
        if (!this.outOfHand(userId)) this.foldIfTheirTurn(seat);
        this.broadcast();
        return;
      }
      await this.cashOutSeat(seat);
      this.balanceBots();
      this.broadcast();
    });
  }

  setSittingOut(userId: string, out: boolean) {
    return this.run(() => {
      const seat = this.findSeat(userId);
      if (!seat) throw new TableError('You are not seated');
      if (!out && seat.stack + seat.pendingTopUp < this.minStackToPlay()) throw new TableError('Top up your chips to play');
      seat.sittingOut = out;
      seat.missedTurns = 0;
      this.broadcast();
      if (!out) this.maybeScheduleStart();
    });
  }

  topUp(userId: string, amount: number) {
    return this.run(async () => {
      const seat = this.findSeat(userId);
      if (!seat) throw new TableError('You are not seated');
      if (!Number.isInteger(amount) || amount <= 0) throw new TableError('Enter a top-up amount');
      if (seat.stack + seat.pendingTopUp + amount > this.s.maxBuyIn) throw new TableError(`You can hold at most ${this.s.maxBuyIn} at this table`);
      if (this.inHand(userId)) {
        // Applied as soon as this hand ends, so the hand's chip count stays exact.
        await this.env.topUp(userId, amount); // wallet → seat row now
        seat.pendingTopUp += amount;
      } else {
        await this.env.topUp(userId, amount);
        seat.stack += amount;
      }
      this.env.walletChanged(userId);
      this.broadcast();
      this.maybeScheduleStart();
    });
  }

  setAutoTopUp(userId: string, on: boolean) {
    return this.run(() => {
      const seat = this.findSeat(userId);
      if (!seat) throw new TableError('You are not seated');
      seat.autoTopUp = on;
      this.broadcast();
    });
  }

  connected(userId: string, isConnected: boolean) {
    return this.run(() => {
      const seat = this.findSeat(userId);
      if (!seat) return;
      seat.connected = isConnected;
      seat.disconnectedAt = isConnected ? null : Date.now();
      if (isConnected) { seat.missedTurns = 0; }
      this.broadcast();
    });
  }

  chatSay(userId: string, name: string, text: unknown) {
    return this.run(() => {
      if (!this.canSeeTable(userId)) throw new TableError('Join the table to chat');
      if (typeof text !== 'string') return;
      const clean = text.replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!clean) return;
      this.pushChat({ name, text: clean, at: Date.now() });
      this.broadcast();
    });
  }

  /** A quick emoji from a player or a watcher. Shown for a moment over their seat; not saved. */
  react(userId: string, name: string, emoji: unknown) {
    if (!this.canSeeTable(userId)) throw new TableError('Join the table first');
    if (typeof emoji !== 'string' || !REACTIONS.includes(emoji)) throw new TableError('Pick one of the reactions');
    const event = { seat: this.seatOf(userId), name, emoji, at: Date.now() };
    const users = new Set<string>(this.watchers);
    for (const s of this.humans()) users.add(s.userId);
    for (const u of users) this.env.emitEvent(u, 'table:reaction', event);
  }

  holdemAction(userId: string, action: HoldemAction) {
    return this.run(() => {
      const h = this.hand;
      if (!(h instanceof HoldemHand)) throw new TableError('No poker hand is running');
      if (!action || typeof action.type !== 'string') throw new TableError('Unknown action');
      this.applyHoldem(h, userId, { type: action.type, amount: typeof action.amount === 'number' ? Math.floor(action.amount) : undefined });
    });
  }

  teenPattiAction(userId: string, action: TPAction) {
    return this.run(() => {
      const h = this.hand;
      if (!(h instanceof TeenPattiHand)) throw new TableError('No Teen Patti hand is running');
      if (!action || typeof action.type !== 'string') throw new TableError('Unknown action');
      this.applyTeenPatti(h, userId, { type: action.type });
    });
  }

  teenPattiSee(userId: string) {
    return this.run(() => {
      const h = this.hand;
      if (!(h instanceof TeenPattiHand)) throw new TableError('No Teen Patti hand is running');
      try { h.see(userId); } catch (e: any) { throw new TableError(e.message); }
      const seat = this.findSeat(userId);
      if (seat) seat.lastAction = { type: 'see', at: Date.now() };
      // The turn view changes (seen players bet more), so refresh everyone.
      this.broadcast();
    });
  }

  teenPattiSideShowAnswer(userId: string, accept: boolean) {
    return this.run(() => {
      const h = this.hand;
      if (!(h instanceof TeenPattiHand)) throw new TableError('No Teen Patti hand is running');
      this.answerSideShow(h, userId, !!accept);
    });
  }

  /** Free every seat and forget the table (an idle private table closing for good). */
  async close() {
    await this.run(async () => {
      this.clearTimers();
      for (const seat of this.players()) await this.cashOutSeat(seat, true);
      this.closed = true;
    });
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    await this.persistChain.catch(() => undefined);
    await this.env.deleteState(this.s.id).catch((e) => this.env.log(`deleteState failed: ${e.message}`));
  }

  /**
   * Server shutting down for a restart: stop the clock, save everything (hand in progress included) and
   * keep every seat, so the next server carries on from exactly here.
   */
  async freeze() {
    await this.run(() => {
      this.clearTimers();
      this.closed = true;
      this.closedMessage = 'The game is restarting, back in a moment';
    }).catch(() => undefined);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    await this.persistNow();
  }

  // ---------- saving and restoring ----------

  snapshot(): TableSnapshot {
    const h = this.hand;
    return JSON.parse(JSON.stringify({
      v: 1,
      settings: this.s,
      seats: this.seats,
      hand: h ? { kind: h instanceof HoldemHand ? 'holdem' : 'teenpatti', state: h.toState() } : null,
      handNo: this.handNo,
      handStartedAt: this.handStartedAt.toISOString(),
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      result: this.result,
      chat: this.chat,
      peeks: [...this.peeks.entries()].map(([k, v]) => [k, [...v]]),
      botCounter: this.botCounter,
      lastActivity: this.lastActivity,
    }));
  }

  /** Rebuild a table from its saved state. Call reconcile() and then resume() before play. */
  static fromSaved(saved: SavedState, t: TableTimings, env: TableEnv, settings?: TableSettings): Table {
    const st = saved.state;
    const table = new Table(settings ?? st.settings, t, env);
    const now = Date.now();
    for (let i = 0; i < table.seats.length; i++) {
      const seat = st.seats[i] ?? null;
      if (!seat) continue;
      // Everyone counts as away until their browser reconnects; the usual grace period applies.
      table.seats[i] = { ...seat, seat: i, connected: seat.isBot, disconnectedAt: seat.isBot ? null : now, missedTurns: 0 };
    }
    if (st.hand) table.hand = st.hand.kind === 'holdem' ? HoldemHand.fromState(st.hand.state) : TeenPattiHand.fromState(st.hand.state);
    table.handNo = st.handNo;
    table.handStartedAt = new Date(st.handStartedAt);
    table.dealerSeat = st.dealerSeat;
    table.phase = table.hand ? 'playing' : st.phase === 'playing' ? 'waiting' : st.phase;
    table.result = st.result;
    table.chat = st.chat ?? [];
    table.peeks = new Map((st.peeks ?? []).map(([k, v]) => [k, new Set(v)]));
    table.botCounter = st.botCounter ?? 0;
    table.lastActivity = st.lastActivity ?? now;
    table.version = saved.version;
    return table;
  }

  /**
   * Match restored seats to the chips the database holds for them. The database is the truth for people's
   * chips: a seat it no longer has is dropped, and a top-up or cash-out that landed just before the
   * restart is applied. Returns the people still seated here.
   */
  reconcile(rows: Map<string, { tableId: string; stack: number }>): string[] {
    const kept: string[] = [];
    const h = this.hand;
    for (const seat of this.humans()) {
      const row = rows.get(seat.userId);
      const hp = h && !h.isOver ? h.players.find((p) => p.id === seat.userId) : undefined;
      if (!row || row.tableId !== this.s.id) {
        if (hp) { seat.leaving = true; seat.stack = 0; seat.pendingTopUp = 0; this.env.log(`seat for ${seat.userId} missing in hand; folding out`); }
        else { this.seats[seat.seat] = null; this.env.log(`seat for ${seat.userId} no longer held; dropped`); }
        continue;
      }
      const expected = (hp ? hp.startStack : seat.stack) + seat.pendingTopUp;
      const diff = row.stack - expected;
      if (diff !== 0) {
        this.env.log(`seat for ${seat.userId} adjusted by ${diff} to match saved chips`);
        if (hp) seat.pendingTopUp = Math.max(0, seat.pendingTopUp + diff);
        else { seat.stack = row.stack; seat.pendingTopUp = 0; }
      }
      kept.push(seat.userId);
    }
    return kept;
  }

  /** Start the clock again after a restore: the player to act gets a fresh turn. */
  resume() {
    return this.run(() => {
      if (this.hand) {
        this.system('The game restarted. Play carries on from where it stopped');
        if (this.hand.isOver) this.endHand();
        else this.afterChange(); // a player marked as leaving folds when their turn comes
      } else {
        this.balanceBots();
        this.broadcast();
        this.maybeScheduleStart();
      }
    });
  }

  private persistSoon() {
    if (this.persistTimer || this.closed) return;
    this.persistTimer = setTimeout(() => { this.persistTimer = null; void this.persistNow(); }, 250);
  }

  private persistNow(): Promise<void> {
    const p = this.persistChain.then(() => this.env.saveState({ tableId: this.s.id, version: ++this.version, state: this.snapshot() }));
    this.persistChain = p.catch((e) => this.env.log(`saveState failed: ${e.message}`));
    return this.persistChain as Promise<void>;
  }

  // ---------- hand lifecycle ----------

  private minStackToPlay() { return this.s.game === 'teenpatti' ? this.minStack : 1; }

  private eligible(): Seat[] {
    return this.players().filter((x) => !x.sittingOut && !x.leaving && x.stack >= this.minStackToPlay());
  }

  private maybeScheduleStart() {
    if (this.hand || this.startTimer || this.closed) return;
    if (this.eligible().length < 2) { if (this.phase !== 'result') this.phase = 'waiting'; return; }
    const delay = this.phase === 'result' ? this.t.betweenHandsMs : 1200;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      this.run(() => this.startHand()).catch((e) => this.env.log(`start failed: ${e.message}`));
    }, delay);
  }

  private startHand() {
    if (this.hand) return;
    this.result = null;
    this.peeks.clear();
    const players = this.eligible();
    if (players.length < 2) { this.phase = 'waiting'; this.broadcast(); return; }
    // Move the dealer button to the next player.
    const seatsInOrder = players.map((p) => p.seat).sort((a, b) => a - b);
    const next = seatsInOrder.find((x) => x > this.dealerSeat) ?? seatsInOrder[0];
    this.dealerSeat = next;
    for (const p of this.players()) p.lastAction = null;
    const input = players.map((p) => ({ id: p.userId, seat: p.seat, stack: p.stack }));
    this.handNo++;
    this.handStartedAt = new Date();
    if (this.s.game === 'holdem') {
      this.hand = new HoldemHand({ smallBlind: this.s.smallBlind!, bigBlind: this.s.bigBlind!, buttonSeat: next, players: input });
    } else {
      this.hand = new TeenPattiHand({ boot: this.s.boot!, chaalLimit: this.s.chaalLimit!, potLimit: this.s.potLimit!, dealerSeat: next, players: input, variant: this.s.variant ?? 'classic' });
    }
    this.phase = 'playing';
    this.lastActivity = Date.now();
    this.afterChange();
  }

  private inHand(userId: string) { return !!this.hand && !this.hand.isOver && !!this.hand.players.find((p) => p.id === userId); }

  private outOfHand(userId: string) {
    const h = this.hand;
    if (!h) return true;
    if (h instanceof HoldemHand) { const p = h.player(userId); return !p || p.folded; }
    const p = h.player(userId); return !p || p.packed;
  }

  /** Who must act right now: a player's turn or a side-show answer. */
  private actor(): { userId: string; kind: 'turn' | 'sideshow' } | null {
    const h = this.hand;
    if (!h || h.isOver) return null;
    if (h instanceof TeenPattiHand && h.pendingSideShow) return { userId: h.pendingSideShow.to, kind: 'sideshow' };
    const p = h.currentPlayer();
    return p ? { userId: p.id, kind: 'turn' } : null;
  }

  private afterChange() {
    const h = this.hand;
    if (!h) return;
    if (h.isOver) { this.endHand(); return; }
    this.turnSeq++;
    const seq = this.turnSeq;
    this.clearTurnTimers();
    const a = this.actor();
    if (!a) { this.broadcast(); return; }
    const seat = this.findSeat(a.userId);
    // A player who left mid-hand folds as soon as it is their turn.
    if (seat?.leaving) {
      if (a.kind === 'sideshow') this.answerSideShow(h as TeenPattiHand, a.userId, false);
      else this.foldIfTheirTurn(seat);
      return;
    }
    this.turnMs = (a.kind === 'sideshow' ? this.t.sideShowSeconds : this.t.turnSeconds) * 1000;
    // Sitting-out or disconnected-and-timed-out players act on a short clock.
    if (seat && seat.sittingOut) this.turnMs = Math.min(this.turnMs, 1500);
    this.deadline = Date.now() + this.turnMs;
    this.turnTimer = setTimeout(() => {
      this.run(() => { if (seq === this.turnSeq) this.onTimeout(); }).catch((e) => this.env.log(`timeout failed: ${e.message}`));
    }, this.turnMs);
    if (seat?.isBot) {
      const delay = this.t.botThinkMinMs + Math.random() * (this.t.botThinkMaxMs - this.t.botThinkMinMs);
      this.botTimer = setTimeout(() => {
        this.run(() => { if (seq === this.turnSeq) this.botAct(); }).catch((e) => this.env.log(`bot failed: ${e.message}`));
      }, delay);
    }
    this.broadcast();
  }

  private onTimeout() {
    const h = this.hand;
    const a = this.actor();
    if (!h || !a) return;
    const seat = this.findSeat(a.userId);
    if (seat && !seat.isBot && a.kind === 'turn') {
      seat.missedTurns++;
      if (seat.missedTurns >= SEAT_TIMEOUTS_BEFORE_SIT_OUT && !seat.sittingOut) {
        seat.sittingOut = true;
        this.system(`${seat.name} is sitting out`);
      }
    }
    if (h instanceof HoldemHand) { this.markAction(a.userId, h.legalActions(a.userId)?.check ? 'check' : 'fold'); h.timeout(a.userId); }
    else {
      if (a.kind === 'turn') this.markAction(a.userId, 'pack');
      h.timeout();
      if (a.kind === 'sideshow') this.afterSideShow(h);
    }
    this.afterChange();
  }

  private botAct() {
    const h = this.hand;
    const a = this.actor();
    if (!h || !a) return;
    if (h instanceof HoldemHand) {
      this.applyHoldem(h, a.userId, holdemBotAction(h, a.userId));
    } else if (a.kind === 'sideshow') {
      this.answerSideShow(h, a.userId, teenPattiBotAcceptsSideShow(h, a.userId));
    } else {
      if (teenPattiBotWantsToSee(h, a.userId)) { h.see(a.userId); }
      this.applyTeenPatti(h, a.userId, teenPattiBotAction(h, a.userId));
    }
  }

  private applyHoldem(h: HoldemHand, userId: string, action: HoldemAction) {
    const before = h.player(userId)?.total ?? 0;
    try { h.act(userId, action); } catch (e: any) { throw new TableError(e.message); }
    const p = h.player(userId)!;
    const put = p.total - before;
    const last = [...h.log].reverse().find((e) => e.id === userId);
    const label = p.allIn && put > 0 ? 'allin' : (last?.type ?? action.type);
    this.markAction(userId, label, put || undefined);
    const seat = this.findSeat(userId);
    if (seat && !seat.isBot) seat.missedTurns = 0;
    this.afterChange();
  }

  private applyTeenPatti(h: TeenPattiHand, userId: string, action: TPAction) {
    const p = h.player(userId);
    const before = p?.total ?? 0;
    const wasBlind = p ? !p.seen : false;
    try { h.act(userId, action); } catch (e: any) { throw new TableError(e.message); }
    const put = h.player(userId)!.total - before;
    let label: string = action.type;
    if ((action.type === 'chaal' || action.type === 'raise') && wasBlind) label = action.type === 'raise' ? 'blind-raise' : 'blind';
    this.markAction(userId, label, put || undefined);
    const seat = this.findSeat(userId);
    if (seat && !seat.isBot) seat.missedTurns = 0;
    if (action.type === 'sideshow' && h.pendingSideShow) {
      const to = this.findSeat(h.pendingSideShow.to);
      this.system(`${seat?.name} asked ${to?.name} for a side show`);
    }
    this.afterChange();
  }

  private answerSideShow(h: TeenPattiHand, userId: string, accept: boolean) {
    try { h.answerSideShow(userId, accept); } catch (e: any) { throw new TableError(e.message); }
    this.afterSideShow(h);
    this.afterChange();
  }

  private afterSideShow(h: TeenPattiHand) {
    const ss = h.lastSideShow;
    if (!ss) return;
    const from = this.findSeat(ss.from); const to = this.findSeat(ss.to);
    if (ss.accepted) {
      if (!this.peeks.has(ss.from)) this.peeks.set(ss.from, new Set());
      if (!this.peeks.has(ss.to)) this.peeks.set(ss.to, new Set());
      this.peeks.get(ss.from)!.add(ss.to); this.peeks.get(ss.to)!.add(ss.from);
      const loser = this.findSeat(ss.loser!);
      this.system(`${to?.name} accepted the side show. ${loser?.name} packed`);
      if (loser) loser.lastAction = { type: 'pack', at: Date.now() };
    } else {
      this.system(`${to?.name} denied the side show`);
      if (to) to.lastAction = { type: 'deny', at: Date.now() };
    }
    void from;
  }

  private foldIfTheirTurn(seat: Seat) {
    const h = this.hand;
    const a = this.actor();
    if (!h || !a || a.userId !== seat.userId) return;
    if (h instanceof HoldemHand) { this.markAction(seat.userId, 'fold'); h.act(seat.userId, { type: 'fold' }); }
    else if (a.kind === 'sideshow') { this.answerSideShow(h, seat.userId, false); return; }
    else { this.markAction(seat.userId, 'pack'); h.act(seat.userId, { type: 'pack' }); }
    this.afterChange();
  }

  private markAction(userId: string, type: string, amount?: number) {
    const seat = this.findSeat(userId);
    if (seat) seat.lastAction = { type, amount, at: Date.now() };
  }

  private endHand() {
    const h = this.hand!;
    this.clearTurnTimers();
    this.deadline = null;
    const isHoldem = h instanceof HoldemHand;
    const winnersSet = new Set<string>();
    const payouts: Record<string, number> = h.result!.payouts;
    let reason = '';
    const revealedById: Record<string, { cards: Card[]; handName: string }> = {};
    if (h instanceof HoldemHand) {
      for (const pot of h.result!.pots) if (pot.eligible.length > 1 || h.result!.pots.length === 1) pot.winners.forEach((w) => winnersSet.add(w));
      for (const [id, r] of Object.entries(h.result!.revealed)) revealedById[id] = { cards: r.cards, handName: r.handName };
      reason = h.result!.showdown ? 'showdown' : 'fold';
    } else {
      h.result!.winners.forEach((w) => winnersSet.add(w));
      Object.assign(revealedById, h.result!.revealed);
      reason = h.result!.reason;
    }
    const nameOf = (id: string) => this.findSeat(id)?.name ?? 'Player';
    const seatOf = (id: string) => h.players.find((p) => p.id === id)!.seat;
    this.result = {
      winners: [...winnersSet].map((id) => ({ seat: seatOf(id), name: nameOf(id), amount: payouts[id], handName: revealedById[id]?.handName ?? null })),
      revealed: Object.fromEntries(Object.entries(revealedById).map(([id, r]) => [seatOf(id), r])),
      reason,
    };
    const pot = h.players.reduce((s, p) => s + p.total, 0);
    for (const w of this.result.winners) this.system(`${w.name} won ${w.amount}${w.handName ? ` with ${w.handName}` : ''}`);

    // Update stacks from the engine.
    const net = h.result!.net;
    for (const p of h.players) { const seat = this.findSeat(p.id); if (seat) seat.stack = p.stack; }
    const summary = {
      game: this.s.game, table: this.s.name, handNo: this.handNo, pot, reason, dealerSeat: this.dealerSeat,
      blinds: isHoldem ? [this.s.smallBlind, this.s.bigBlind] : undefined, boot: isHoldem ? undefined : this.s.boot,
      variant: isHoldem ? undefined : (h as TeenPattiHand).variant, joker: isHoldem ? undefined : (h as TeenPattiHand).jokerCard,
      board: isHoldem ? (h as HoldemHand).board : [],
      players: h.players.map((p) => ({
        userId: p.id, name: nameOf(p.id), seat: p.seat, net: net[p.id], won: winnersSet.has(p.id), startStack: p.startStack,
        cards: isHoldem ? (p as any).hole : (p as any).cards, revealed: !!revealedById[p.id],
        handName: revealedById[p.id]?.handName ?? null, isBot: !!this.findSeat(p.id)?.isBot,
      })),
      // Names and seats only: user ids stay out of history.
      log: h.log.map((e: any) => ({
        ...e, name: e.id ? nameOf(e.id) : undefined, seat: e.id ? seatOf(e.id) : undefined, id: undefined,
        target: e.target ? nameOf(e.target) : undefined, targetSeat: e.target ? seatOf(e.target) : undefined,
        loser: e.loser ? nameOf(e.loser) : undefined, loserSeat: e.loser ? seatOf(e.loser) : undefined,
      })),
    };
    const humanPlayers = h.players.filter((p) => !this.findSeat(p.id)?.isBot && this.findSeat(p.id));
    const record = {
      tableId: this.s.id, tableName: this.s.name, game: this.s.game, startedAt: this.handStartedAt, pot, summary,
      // A top-up bought during the hand is already on the seat row, so it is part of the saved stack.
      players: humanPlayers.map((p) => ({ userId: p.id, net: net[p.id], won: winnersSet.has(p.id), stackAfter: p.stack + (this.findSeat(p.id)?.pendingTopUp ?? 0) })),
    };
    this.hand = null;
    this.phase = 'result';
    this.broadcast();
    // Persist, then tidy seats, before the next queued call runs.
    const saved = this.persistChain.then(() =>
      this.env.recordHand(record, { tableId: this.s.id, version: ++this.version, state: this.snapshot() }));
    this.persistChain = saved.catch(() => undefined);
    this.pending.push(saved
      .catch((e) => this.env.log(`recordHand failed: ${e.message}`))
      .then(() => this.afterHandHousekeeping())
      .catch((e) => this.env.log(`housekeeping failed: ${e.message}`)));
  }

  /** Periodic check: free seats of people who dropped off while no hand needed them. */
  sweep() {
    return this.run(async () => {
      if (this.hand) return;
      let changed = false;
      for (const seat of this.players()) {
        if (!seat.isBot && !seat.connected && seat.disconnectedAt && Date.now() - seat.disconnectedAt > this.t.disconnectGraceMs) {
          await this.cashOutSeat(seat); changed = true;
        }
      }
      if (changed) { this.balanceBots(); this.broadcast(); }
    });
  }

  private async afterHandHousekeeping() {
    for (const seat of this.players()) {
      if (seat.pendingTopUp) { seat.stack += seat.pendingTopUp; seat.pendingTopUp = 0; }
      const gone = !seat.isBot && !seat.connected && seat.disconnectedAt && Date.now() - seat.disconnectedAt > this.t.disconnectGraceMs;
      if (seat.leaving || gone) { await this.cashOutSeat(seat); continue; }
      if (seat.isBot && seat.stack < this.minStackToPlay() * (this.s.game === 'holdem' ? this.s.bigBlind! : 1)) {
        // Bots that run low leave and a fresh one may take their place.
        this.removeSeat(seat);
        continue;
      }
      if (!seat.isBot && seat.autoTopUp && seat.stack < this.minStackToPlay() && seat.connected) {
        const amount = Math.min(this.s.maxBuyIn, Math.max(seat.buyInTarget, this.s.minBuyIn)) - seat.stack;
        try {
          await this.env.topUp(seat.userId, amount);
          seat.stack += amount;
          this.system(`${seat.name} topped up ${amount}`);
        } catch { /* not enough in the wallet: they sit out below */ }
      }
      if (!seat.isBot && seat.stack < this.minStackToPlay() && !seat.sittingOut) {
        seat.sittingOut = true;
        this.system(`${seat.name} needs more chips to keep playing`);
      }
      if (!seat.isBot) this.env.walletChanged(seat.userId);
    }
    this.balanceBots();
    this.broadcast();
    this.maybeScheduleStart();
  }

  private async cashOutSeat(seat: Seat, silent = false) {
    this.removeSeat(seat);
    if (!seat.isBot) {
      try { await this.env.cashOut(seat.userId, seat.stack + seat.pendingTopUp, this.s.id); }
      catch (e: any) { this.env.log(`cashOut failed for ${seat.userId}: ${e.message}`); }
      this.env.released(seat.userId);
      this.env.walletChanged(seat.userId);
      if (!silent) this.system(`${seat.name} left the table`);
    }
  }

  private removeSeat(seat: Seat) {
    if (this.seats[seat.seat] === seat) this.seats[seat.seat] = null;
    this.env.changed(this);
  }

  // ---------- bots ----------

  private balanceBots() {
    if (!this.t.botsEnabled || this.s.bots <= 0) {
      for (const b of this.players().filter((x) => x.isBot)) if (!this.inHand(b.userId)) this.removeSeat(b);
      return;
    }
    const humans = this.humans().length;
    const bots = this.players().filter((x) => x.isBot);
    let target = humans === 0 ? 0 : Math.min(this.s.bots, Math.max(0, this.s.maxSeats - humans - 1));
    if (humans === 1 && target === 0 && this.s.maxSeats > 1) target = 1;
    if (bots.length > target) {
      for (const b of bots.slice(target)) { if (this.inHand(b.userId)) b.leaving = true; else this.removeSeat(b); }
    } else {
      for (let i = bots.length; i < target; i++) {
        const free = this.seats.findIndex((x) => x === null);
        if (free < 0) break;
        this.botCounter++;
        const name = BOT_NAMES[(this.botCounter * 7 + this.s.id.length) % BOT_NAMES.length];
        const stack = this.s.game === 'holdem' ? this.s.bigBlind! * 100 : Math.round(this.minStack * 1.5);
        this.seats[free] = {
          seat: free, userId: `bot:${this.s.id}:${this.botCounter}`, name: `${name} (bot)`, avatar: (this.botCounter * 5) % 12,
          isBot: true, stack: Math.min(Math.max(stack, this.s.minBuyIn), this.s.maxBuyIn), sittingOut: false, connected: true,
          missedTurns: 0, leaving: false, disconnectedAt: null, pendingTopUp: 0, lastAction: null, autoTopUp: false, buyInTarget: 0,
        };
      }
    }
    this.env.changed(this);
  }

  // ---------- views ----------

  private findSeat(userId: string) { return this.seats.find((x) => x?.userId === userId) ?? undefined; }

  private system(text: string) { this.pushChat({ name: '', text, at: Date.now(), system: true }); }
  private pushChat(m: ChatMessage) { this.chat.push(m); if (this.chat.length > 40) this.chat.shift(); }

  private clearTurnTimers() {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);
    this.turnTimer = null; this.botTimer = null;
  }
  private clearTimers() {
    this.clearTurnTimers();
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  broadcast() {
    const users = new Set<string>(this.watchers);
    for (const s of this.humans()) users.add(s.userId);
    for (const u of users) this.sendTo(u);
    this.env.changed(this);
    this.persistSoon();
  }

  sendTo(userId: string) { this.env.emitView(userId, this.viewFor(userId)); }

  summary() {
    return {
      id: this.s.id, name: this.s.name, game: this.s.game, isPrivate: this.s.isPrivate,
      stakes: this.s.game === 'holdem' ? `${this.s.smallBlind}/${this.s.bigBlind}` : `Boot ${this.s.boot}`,
      variant: this.s.game === 'teenpatti' ? this.s.variant ?? 'classic' : null,
      minBuyIn: this.s.minBuyIn, maxBuyIn: this.s.maxBuyIn,
      players: this.players().length, humans: this.humans().length, maxSeats: this.s.maxSeats,
    };
  }

  viewFor(userId: string): TableView {
    const h = this.hand;
    const hp = h instanceof HoldemHand ? h : null;
    const tp = h instanceof TeenPattiHand ? h : null;
    const a = this.actor();
    const mySeat = this.findSeat(userId);
    const peeks = this.peeks.get(userId);
    const revealedBySeat = this.result?.revealed ?? {};
    const seats: (SeatView | null)[] = this.seats.map((s) => {
      if (!s) return null;
      const hpP = hp?.player(s.userId);
      const tpP = tp?.player(s.userId);
      const inHand = !!(hpP || tpP);
      let cards: Card[] | null = null;
      if (revealedBySeat[s.seat]) cards = revealedBySeat[s.seat].cards;
      else if (hpP && s.userId === userId) cards = hpP.hole;
      else if (tpP && ((s.userId === userId && tpP.seen) || peeks?.has(s.userId))) cards = tpP.cards;
      return {
        seat: s.seat, userId: s.isBot ? '' : s.userId, name: s.name, avatar: s.avatar, isBot: s.isBot,
        stack: hpP ? hpP.stack : tpP ? tpP.stack : s.stack,
        sittingOut: s.sittingOut, connected: s.connected, leaving: s.leaving,
        inHand, folded: !!(hpP?.folded || tpP?.packed), allIn: !!hpP?.allIn, seen: !!tpP?.seen,
        bet: hpP ? hpP.bet : 0, total: hpP ? hpP.total : tpP ? tpP.total : 0,
        cards, cardCount: hpP ? 2 : tpP ? 3 : 0, isTurn: !!a && a.userId === s.userId,
        lastAction: s.lastAction, handName: revealedBySeat[s.seat]?.handName ?? null,
        isDealer: s.seat === this.dealerSeat && (this.phase !== 'waiting'),
        isSB: !!hp && hp.players[hp.sbIndex]?.id === s.userId,
        isBB: !!hp && hp.players[hp.bbIndex]?.id === s.userId,
      };
    });
    const seatNo = (id: string | undefined) => (id ? this.findSeat(id)?.seat ?? null : null);
    let hand: TableView['hand'] = null;
    if (h) {
      const pss = tp?.pendingSideShow; const lss = tp?.lastSideShow;
      hand = {
        street: hp ? hp.street : 'betting',
        board: hp ? hp.board : [],
        pot: hp ? hp.players.reduce((x, p) => x + p.total - p.bet, 0) : h.pot,
        currentBet: hp ? hp.currentBet : 0,
        minRaise: hp ? hp.minRaise : 0,
        stake: tp ? tp.stake : 0,
        toActSeat: a ? seatNo(a.userId) : null,
        deadline: this.deadline,
        turnMs: this.turnMs,
        pendingSideShow: pss ? { fromSeat: seatNo(pss.from)!, toSeat: seatNo(pss.to)! } : null,
        lastSideShow: lss ? { fromSeat: seatNo(lss.from)!, toSeat: seatNo(lss.to)!, accepted: lss.accepted, loserSeat: seatNo(lss.loser) } : null,
        joker: tp ? tp.jokerCard : null,
      };
    }
    let sideShowAsk: TableView['you']['sideShowAsk'] = null;
    if (tp?.pendingSideShow?.to === userId) {
      const from = this.findSeat(tp.pendingSideShow.from);
      sideShowAsk = { fromSeat: from?.seat ?? -1, name: from?.name ?? '' };
    }
    const tpMe = tp?.player(userId);
    return {
      id: this.s.id, name: this.s.name, game: this.s.game, isPrivate: this.s.isPrivate, code: this.s.code ?? null,
      settings: {
        maxSeats: this.s.maxSeats, bots: this.s.bots, smallBlind: this.s.smallBlind, bigBlind: this.s.bigBlind,
        boot: this.s.boot, chaalLimit: this.s.chaalLimit, potLimit: this.s.potLimit, variant: this.s.variant ?? 'classic', minBuyIn: this.s.minBuyIn,
        maxBuyIn: this.s.maxBuyIn, turnSeconds: this.t.turnSeconds, minStack: this.minStack,
      },
      serverNow: Date.now(),
      handNo: this.handNo,
      phase: this.phase,
      seats,
      hand,
      you: {
        userId, seat: mySeat?.seat ?? null, sittingOut: !!mySeat?.sittingOut, pendingTopUp: mySeat?.pendingTopUp ?? 0, autoTopUp: !!mySeat?.autoTopUp,
        holdem: hp ? hp.legalActions(userId) : null,
        teenpatti: tp ? tp.legalActions(userId) : null,
        canSee: !!tpMe && !tpMe.seen && !tpMe.packed && !tp!.isOver,
        sideShowAsk,
      },
      result: this.result,
      chat: this.chat,
    };
  }
}
