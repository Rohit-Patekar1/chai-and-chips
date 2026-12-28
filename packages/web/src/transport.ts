import { ls } from './storage';
import { io, Socket } from 'socket.io-client';
import { SERVER_URL } from './api';
import { Table, TableSettings, TableView } from '../../server/src/game/table';
import { teenPattiMinStack } from '@cc/engine';

type Listener = (d: any) => void;

/** Both online play (socket.io) and offline practice (the same table code, in the browser) look like this. */
export interface Transport {
  readonly kind: 'online' | 'practice';
  emit<T = any>(event: string, payload?: unknown): Promise<T>;
  on(event: string, fn: Listener): () => void;
  close(): void;
}

class Emitter {
  private ls = new Map<string, Set<Listener>>();
  on(ev: string, fn: Listener) {
    if (!this.ls.has(ev)) this.ls.set(ev, new Set());
    this.ls.get(ev)!.add(fn);
    return () => { this.ls.get(ev)?.delete(fn); };
  }
  fire(ev: string, d?: unknown) { this.ls.get(ev)?.forEach((f) => f(d)); }
}

export class OnlineTransport extends Emitter implements Transport {
  readonly kind = 'online' as const;
  readonly socket: Socket;
  constructor(token: string) {
    super();
    this.socket = io(SERVER_URL || undefined, {
      auth: { token }, transports: ['websocket', 'polling'],
      reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 4000,
    });
    this.socket.on('connect', () => this.fire('status', { connected: true }));
    this.socket.on('disconnect', () => this.fire('status', { connected: false }));
    this.socket.io.on('reconnect', () => this.fire('reconnected'));
    this.socket.onAny((ev, d) => this.fire(ev, d));
  }
  emit<T = any>(event: string, payload?: unknown): Promise<T> {
    return new Promise((res, rej) => {
      this.socket.timeout(8000).emit(event, payload, (err: unknown, r: { ok: boolean; data?: T; error?: string }) => {
        if (err) return rej(new Error('The server did not answer. Check your connection.'));
        if (!r?.ok) return rej(new Error(r?.error || 'Something went wrong'));
        res(r.data as T);
      });
    });
  }
  get connected() { return this.socket.connected; }
  close() { this.socket.disconnect(); }
}

// ---------------- practice (offline, against bots) ----------------

const WALLET_KEY = 'cc.practice.wallet';
const HISTORY_KEY = 'cc.practice.history';
export const PRACTICE_USER = { id: 'you', username: 'You', avatar: 0 };

function practiceTables(): TableSettings[] {
  const boot = 10; const chaalLimit = boot * 32; const potLimit = boot * 512;
  const min = teenPattiMinStack(boot, chaalLimit, potLimit);
  return [
    { id: 'practice-tp', name: 'Practice · Teen Patti', game: 'teenpatti', maxSeats: 5, isPrivate: false, bots: 4, boot, chaalLimit, potLimit, minBuyIn: min, maxBuyIn: min * 3 },
    { id: 'practice-muflis', name: 'Practice · Muflis', game: 'teenpatti', variant: 'muflis', maxSeats: 5, isPrivate: false, bots: 4, boot, chaalLimit, potLimit, minBuyIn: min, maxBuyIn: min * 3 },
    { id: 'practice-ak47', name: 'Practice · AK47', game: 'teenpatti', variant: 'ak47', maxSeats: 5, isPrivate: false, bots: 4, boot, chaalLimit, potLimit, minBuyIn: min, maxBuyIn: min * 3 },
    { id: 'practice-joker', name: 'Practice · Joker', game: 'teenpatti', variant: 'joker', maxSeats: 5, isPrivate: false, bots: 4, boot, chaalLimit, potLimit, minBuyIn: min, maxBuyIn: min * 3 },
    { id: 'practice-he', name: "Practice · Hold'em", game: 'holdem', maxSeats: 6, isPrivate: false, bots: 4, smallBlind: 10, bigBlind: 20, minBuyIn: 800, maxBuyIn: 4000 },
  ];
}

export class PracticeTransport extends Emitter implements Transport {
  readonly kind = 'practice' as const;
  private tables = new Map<string, Table>();
  private user = { ...PRACTICE_USER };
  private seats = new Map<string, number>(); // tableId -> stack held there

  constructor(name: string, avatar: number) {
    super();
    this.user.username = name || 'You'; this.user.avatar = avatar;
    if (ls.getItem(WALLET_KEY) === null) this.wallet = 100000;
    for (const s of practiceTables()) {
      this.tables.set(s.id, new Table(s, {
        turnSeconds: 25, sideShowSeconds: 12, betweenHandsMs: 3200, disconnectGraceMs: 1e12,
        botThinkMinMs: 700, botThinkMaxMs: 2000, botsEnabled: true,
      }, {
        sit: async (_u, tid, buyIn) => {
          if (buyIn > this.wallet) throw new Error('Not enough practice chips');
          this.wallet -= buyIn; this.seats.set(tid, buyIn);
        },
        topUp: async (_u, amount) => {
          if (amount > this.wallet) throw new Error('Not enough practice chips');
          this.wallet -= amount;
        },
        cashOut: async (_u, stack, tid) => { this.wallet += stack; this.seats.delete(tid); },
        recordHand: async (h) => {
          const me = h.players.find((p) => p.userId === this.user.id);
          if (!me) return null;
          const list = JSON.parse(ls.getItem(HISTORY_KEY) || '[]');
          const summary = h.summary as any;
          summary.players = summary.players.map((p: any) => ({ ...p, you: p.userId === this.user.id, cards: p.userId === this.user.id || p.revealed ? p.cards : null, userId: undefined }));
          list.unshift({ id: String(Date.now()), game: h.game, table: h.tableName, endedAt: new Date().toISOString(), net: me.net, won: me.won, summary });
          ls.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 30)));
          return null;
        },
        // Practice tables live in this browser tab only, so there is nothing to save for restarts.
        saveState: async () => undefined,
        deleteState: async () => undefined,
        emitView: (_u, v: TableView) => this.fire('table:state', v),
        emitEvent: (_u, ev, data) => this.fire(ev, data),
        walletChanged: () => this.fire('wallet', { chips: this.wallet, seat: null }),
        changed: () => undefined,
        released: () => undefined,
        log: (m) => console.warn(m),
      }));
    }
  }

  get wallet() { return Number(ls.getItem(WALLET_KEY) || 0); }
  set wallet(v: number) { ls.setItem(WALLET_KEY, String(v)); }

  static history() { return JSON.parse(ls.getItem(HISTORY_KEY) || '[]'); }

  private table(id: unknown) {
    const t = this.tables.get(String(id));
    if (!t) throw new Error('No such practice table');
    return t;
  }

  async emit<T = any>(event: string, p: any = {}): Promise<T> {
    const u = this.user.id;
    const r = await (async (): Promise<unknown> => {
      switch (event) {
        case 'lobby:subscribe': return [...this.tables.values()].map((t) => t.summary());
        case 'table:watch': { const t = this.table(p.tableId); t.watch(u); return { tableId: t.s.id }; }
        case 'table:unwatch': return null;
        case 'table:sit': {
          for (const [tid] of this.seats) if (tid !== p.tableId) await this.table(tid).leave(u);
          return this.table(p.tableId).sit(this.user, Number(p.seat), Number(p.buyIn));
        }
        case 'table:leave': return this.table(p.tableId).leave(u);
        case 'table:react': return this.table(p.tableId).react(u, this.user.username, p.emoji);
        case 'table:sitout': return this.table(p.tableId).setSittingOut(u, !!p.out);
        case 'table:autotopup': return this.table(p.tableId).setAutoTopUp(u, !!p.on);
        case 'table:topup': return this.table(p.tableId).topUp(u, Number(p.amount));
        case 'holdem:act': return this.table(p.tableId).holdemAction(u, { type: p.type, amount: p.amount });
        case 'tp:act': return this.table(p.tableId).teenPattiAction(u, { type: p.type });
        case 'tp:see': return this.table(p.tableId).teenPattiSee(u);
        case 'tp:sideshow-answer': return this.table(p.tableId).teenPattiSideShowAnswer(u, !!p.accept);
        case 'chat:send': return this.table(p.tableId).chatSay(u, this.user.username, p.text);
        default: throw new Error('Voice, video and private tables need online play');
      }
    })();
    return r as T;
  }

  close() { for (const t of this.tables.values()) t.close().catch(() => undefined); }
}
