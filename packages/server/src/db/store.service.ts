import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from './db.service';

export class GameError extends Error {}

export interface SavedTable { tableId: string; version: number; state: any }

export interface HandRecord {
  tableId: string;
  tableName: string;
  game: string;
  startedAt: Date;
  pot: number;
  summary: unknown;
  players: { userId: string; net: number; won: boolean; stackAfter: number }[];
}

/** All chip movements go through here, each in one database transaction. */
@Injectable()
export class StoreService {
  private readonly log = new Logger('Store');
  constructor(private readonly db: DbService) {}

  private async ledger(c: PoolClient, userId: string, delta: number, reason: string, ref: string | null) {
    const r = await c.query('select chips from users where id=$1', [userId]);
    await c.query('insert into ledger(user_id, delta, reason, ref, wallet_after) values ($1,$2,$3,$4,$5)',
      [userId, delta, reason, ref, r.rows[0].chips]);
  }

  async wallet(userId: string): Promise<number> {
    const r = await this.db.query('select chips from users where id=$1', [userId]);
    return r.rows[0] ? Number(r.rows[0].chips) : 0;
  }

  /** Move a buy-in from the wallet onto a table seat. */
  async sit(userId: string, tableId: string, buyIn: number) {
    await this.db.tx(async (c) => {
      const upd = await c.query('update users set chips = chips - $2 where id=$1 and chips >= $2 returning chips', [userId, buyIn]);
      if (!upd.rowCount) throw new GameError('Not enough chips in your wallet');
      const ins = await c.query('insert into seats(user_id, table_id, stack) values ($1,$2,$3) on conflict (user_id) do nothing', [userId, tableId, buyIn]);
      if (!ins.rowCount) throw new GameError('You are already seated at a table');
      await this.ledger(c, userId, -buyIn, 'buy-in', tableId);
    });
  }

  async topUp(userId: string, amount: number) {
    await this.db.tx(async (c) => {
      const upd = await c.query('update users set chips = chips - $2 where id=$1 and chips >= $2', [userId, amount]);
      if (!upd.rowCount) throw new GameError('Not enough chips in your wallet');
      const s = await c.query('update seats set stack = stack + $2, updated_at=now() where user_id=$1', [userId, amount]);
      if (!s.rowCount) throw new GameError('You are not seated');
      await this.ledger(c, userId, -amount, 'top-up', null);
    });
  }

  /** Return the seat stack to the wallet and free the seat. */
  async cashOut(userId: string, stack: number, tableId: string): Promise<void> {
    await this.db.tx(async (c) => {
      const del = await c.query('delete from seats where user_id=$1 returning stack', [userId]);
      if (!del.rowCount) return;
      // The in-memory stack is the truth after a completed hand; it is persisted at every hand end, so both match.
      const amount = Number(del.rows[0].stack);
      if (amount !== stack) this.log.warn(`Cash-out mismatch for ${userId}: db ${amount} vs table ${stack}; using db`);
      await c.query('update users set chips = chips + $2 where id=$1', [userId, amount]);
      await this.ledger(c, userId, amount, 'cash-out', tableId);
    });
  }

  /** Save a table's state for restarts. A save never replaces a newer one. */
  async saveTableState(s: SavedTable, c?: PoolClient) {
    const sql = `insert into table_state(table_id, version, state) values ($1,$2,$3)
      on conflict (table_id) do update set version=excluded.version, state=excluded.state, updated_at=now()
      where table_state.version < excluded.version`;
    const params = [s.tableId, s.version, JSON.stringify(s.state)];
    if (c) await c.query(sql, params); else await this.db.query(sql, params);
  }

  async deleteTableState(tableId: string) {
    await this.db.query('delete from table_state where table_id=$1', [tableId]);
  }

  async loadTableStates(): Promise<SavedTable[]> {
    const r = await this.db.query('select table_id, version, state from table_state');
    return r.rows.map((x) => ({ tableId: x.table_id, version: Number(x.version), state: x.state }));
  }

  /** Who holds chips on a seat right now, by user. */
  async seatRows(): Promise<Map<string, { tableId: string; stack: number }>> {
    const r = await this.db.query('select user_id, table_id, stack from seats');
    return new Map(r.rows.map((x) => [String(x.user_id), { tableId: x.table_id, stack: Number(x.stack) }]));
  }

  /** Return one seat's chips to the wallet after a restart found no table holding it. */
  async refundSeat(userId: string) {
    await this.db.tx(async (c) => {
      const del = await c.query('delete from seats where user_id=$1 returning stack, table_id', [userId]);
      if (!del.rowCount) return;
      await c.query('update users set chips = chips + $2 where id=$1', [userId, del.rows[0].stack]);
      await this.ledger(c, userId, Number(del.rows[0].stack), 'restart-refund', del.rows[0].table_id);
    });
  }

  /** Save a finished hand, every human player's new stack and (optionally) the table's state, atomically. */
  async recordHand(h: HandRecord, saved?: SavedTable): Promise<string | null> {
    if (!h.players.length) { if (saved) await this.saveTableState(saved); return null; }
    return this.db.tx(async (c) => {
      if (saved) await this.saveTableState(saved, c);
      const r = await c.query('insert into hands(table_id, table_name, game, started_at, summary) values ($1,$2,$3,$4,$5) returning id',
        [h.tableId, h.tableName, h.game, h.startedAt, JSON.stringify(h.summary)]);
      const handId = String(r.rows[0].id);
      for (const p of h.players) {
        await c.query('update seats set stack=$2, updated_at=now() where user_id=$1', [p.userId, p.stackAfter]);
        await c.query('insert into hand_players(hand_id, user_id, game, net, won, pot) values ($1,$2,$3,$4,$5,$6)',
          [handId, p.userId, h.game, p.net, p.won, h.pot]);
      }
      return handId;
    });
  }

  async claimBonus(userId: string, amount: number, brokeThreshold: number): Promise<{ ok: boolean; nextAt: string | null; chips: number }> {
    return this.db.tx(async (c) => {
      const u = await c.query(`select chips, last_bonus_at, coalesce((select stack from seats where user_id=$1),0) as seat
        from users where id=$1 for update`, [userId]);
      const row = u.rows[0];
      const last: Date | null = row.last_bonus_at;
      const broke = Number(row.chips) + Number(row.seat) < brokeThreshold;
      const next = last ? new Date(last.getTime() + 24 * 3600 * 1000) : null;
      if (!broke && next && next > new Date()) return { ok: false, nextAt: next.toISOString(), chips: Number(row.chips) };
      const upd = await c.query('update users set chips = chips + $2, last_bonus_at = now() where id=$1 returning chips', [userId, amount]);
      await this.ledger(c, userId, amount, broke ? 'refill' : 'daily-bonus', null);
      return { ok: true, nextAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), chips: Number(upd.rows[0].chips) };
    });
  }

  async stats(userId: string) {
    const r = await this.db.query(`select game, count(*)::int as hands, sum(case when won then 1 else 0 end)::int as won,
      coalesce(sum(net),0)::bigint as net, coalesce(max(net),0)::bigint as best, coalesce(max(case when won then pot end),0)::bigint as biggest_pot
      from hand_players where user_id=$1 group by game`, [userId]);
    return r.rows.map((x) => ({ game: x.game, hands: x.hands, won: x.won, net: Number(x.net), bestWin: Number(x.best), biggestPot: Number(x.biggest_pot) }));
  }

  async history(userId: string, limit = 30) {
    const r = await this.db.query(`select h.id, h.game, h.table_name, h.ended_at, h.summary, hp.net, hp.won
      from hand_players hp join hands h on h.id = hp.hand_id where hp.user_id=$1 order by hp.hand_id desc limit $2`, [userId, limit]);
    return r.rows.map((x) => {
      const summary = x.summary ?? {};
      // Only your own cards and cards shown at showdown are visible in history.
      const players = (summary.players ?? []).map((p: any) => ({
        name: p.name, seat: p.seat, net: p.net, won: p.won, isBot: p.isBot, handName: p.handName, revealed: p.revealed,
        you: p.userId === userId,
        cards: p.userId === userId || p.revealed ? p.cards : null,
      }));
      return { id: String(x.id), game: x.game, table: x.table_name, endedAt: x.ended_at, net: Number(x.net), won: x.won, summary: { ...summary, players } };
    });
  }

  async leaderboard(limit = 20) {
    const r = await this.db.query(`select u.username, u.avatar, u.chips + coalesce(s.stack,0) as total
      from users u left join seats s on s.user_id = u.id order by total desc, u.id asc limit $1`, [limit]);
    return r.rows.map((x) => ({ username: x.username, avatar: x.avatar, chips: Number(x.total) }));
  }
}
