import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Server } from 'socket.io';
import { Table, TableSettings, TableError, GameKind, TableView } from './table';
import { StoreService } from '../db/store.service';
import { config } from '../config';
import { teenPattiMinStack } from '@cc/engine';

function tpTable(id: string, name: string, boot: number, bots: number, maxSeats = 5): TableSettings {
  const chaalLimit = boot * 32; const potLimit = boot * 512;
  const min = teenPattiMinStack(boot, chaalLimit, potLimit);
  return { id, name, game: 'teenpatti', maxSeats, isPrivate: false, bots, boot, chaalLimit, potLimit, minBuyIn: min, maxBuyIn: min * 3 };
}
function heTable(id: string, name: string, sb: number, bb: number, bots: number, maxSeats = 6): TableSettings {
  return { id, name, game: 'holdem', maxSeats, isPrivate: false, bots, smallBlind: sb, bigBlind: bb, minBuyIn: bb * 40, maxBuyIn: bb * 200 };
}

@Injectable()
export class TablesService implements OnModuleDestroy {
  private readonly log = new Logger('Tables');
  private tables = new Map<string, Table>();
  private userTable = new Map<string, string>(); // userId -> table where seated
  private server: Server | null = null;
  private lobbyTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout;

  constructor(private readonly store: StoreService) {
    for (const s of [
      tpTable('tp-chai', 'Chai Corner', 10, 3),
      tpTable('tp-royal', 'Royal Patti', 100, 3),
      heTable('he-casual', 'Casual Hold\'em', 5, 10, 3),
      heTable('he-highroller', 'High Roller Hold\'em', 50, 100, 3),
    ]) this.create(s);
    this.sweepTimer = setInterval(() => this.sweep(), 15000);
  }

  attach(server: Server) { this.server = server; }

  count() { return this.tables.size; }

  private create(s: TableSettings): Table {
    const t = new Table(s, {
      turnSeconds: config.turnSeconds, sideShowSeconds: config.sideShowSeconds, betweenHandsMs: config.betweenHandsMs,
      disconnectGraceMs: config.disconnectGraceMs, botThinkMinMs: config.botThinkMinMs, botThinkMaxMs: config.botThinkMaxMs,
      botsEnabled: config.botsEnabled,
    }, {
      sit: (u, tid, b) => this.store.sit(u, tid, b),
      topUp: (u, a) => this.store.topUp(u, a),
      cashOut: (u, st, tid) => this.store.cashOut(u, st, tid),
      recordHand: (h) => this.store.recordHand(h),
      emitView: (u, v: TableView) => this.server?.to(`user:${u}`).emit('table:state', v),
      walletChanged: (u) => this.pushWallet(u),
      changed: () => this.lobbyChanged(),
      released: (u) => { if (this.userTable.get(u) === s.id) this.userTable.delete(u); },
      log: (m) => this.log.warn(`[${s.id}] ${m}`),
    });
    this.tables.set(s.id, t);
    return t;
  }

  get(id: unknown): Table {
    const t = typeof id === 'string' ? this.tables.get(id) : undefined;
    if (!t) throw new TableError('That table does not exist any more');
    return t;
  }

  byCode(code: unknown): Table {
    const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
    for (const t of this.tables.values()) if (t.s.isPrivate && t.s.code === c) return t;
    throw new TableError('No private table with that code');
  }

  seatOf(userId: string) {
    const id = this.userTable.get(userId);
    if (!id) return null;
    const t = this.tables.get(id);
    return t ? { tableId: id, seat: t.seatOf(userId), name: t.s.name } : null;
  }

  async sit(user: { id: string; username: string; avatar: number }, tableId: unknown, seat: unknown, buyIn: unknown) {
    const t = this.get(tableId);
    const current = this.userTable.get(user.id);
    if (current && current !== t.s.id) throw new TableError('Leave your other table first');
    this.userTable.set(user.id, t.s.id);
    try { await t.sit(user, Number(seat), Number(buyIn)); }
    catch (e) { if (!t.hasUser(user.id) && this.userTable.get(user.id) === t.s.id) this.userTable.delete(user.id); throw e; }
  }

  createPrivate(user: { id: string }, opts: any): Table {
    const game: GameKind = opts?.game === 'holdem' ? 'holdem' : 'teenpatti';
    const mine = [...this.tables.values()].filter((t) => t.s.isPrivate && t.s.ownerId === user.id);
    if (mine.length >= 2) throw new TableError('You can have two private tables at a time');
    let code = '';
    do { code = randomBytes(4).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 6); } while (code.length < 6 || this.findCode(code));
    const id = `p-${code.toLowerCase()}`;
    const bots = opts?.bots ? 3 : 0;
    let s: TableSettings;
    if (game === 'holdem') {
      const bbChoices = [10, 20, 50, 100, 200, 500];
      const bb = bbChoices.includes(Number(opts?.bigBlind)) ? Number(opts.bigBlind) : 20;
      s = heTable(id, `${String(opts?.name || 'Private game').slice(0, 24)}`, bb / 2, bb, bots, Number(opts?.maxSeats) === 9 ? 9 : 6);
    } else {
      const bootChoices = [5, 10, 25, 50, 100, 250];
      const boot = bootChoices.includes(Number(opts?.boot)) ? Number(opts.boot) : 10;
      s = tpTable(id, `${String(opts?.name || 'Private game').slice(0, 24)}`, boot, bots, Number(opts?.maxSeats) === 7 ? 7 : 5);
    }
    s.isPrivate = true; s.code = code; s.ownerId = user.id;
    const t = this.create(s);
    this.lobbyChanged();
    return t;
  }

  private findCode(code: string) { for (const t of this.tables.values()) if (t.s.code === code) return true; return false; }

  lobby() {
    return [...this.tables.values()].filter((t) => !t.s.isPrivate).map((t) => t.summary());
  }

  private lobbyChanged() {
    if (this.lobbyTimer || !this.server) return;
    this.lobbyTimer = setTimeout(() => { this.lobbyTimer = null; this.server?.to('lobby').emit('lobby:tables', this.lobby()); }, 300);
  }

  async pushWallet(userId: string) {
    if (!this.server) return;
    const chips = await this.store.wallet(userId).catch(() => null);
    this.server.to(`user:${userId}`).emit('wallet', { chips, seat: this.seatOf(userId) });
  }

  private sweep() {
    for (const t of this.tables.values()) {
      t.sweep().catch(() => undefined);
      // Private tables close after 30 idle minutes with nobody seated.
      if (t.s.isPrivate && t.humans().length === 0 && Date.now() - t.lastActivity > 30 * 60 * 1000) {
        t.close().catch(() => undefined);
        this.tables.delete(t.s.id);
        this.lobbyChanged();
      }
    }
  }

  async onModuleDestroy() {
    clearInterval(this.sweepTimer);
    for (const t of this.tables.values()) await t.close().catch(() => undefined);
  }
}
