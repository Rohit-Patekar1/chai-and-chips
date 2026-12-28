/**
 * End-to-end: starts the real compiled server against a test database, connects several
 * socket.io clients and plays full games of both kinds. Needs Postgres (TEST_DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, ChildProcess, execSync } from 'child_process';
import { io, Socket } from 'socket.io-client';
import { Client } from 'pg';
import { resolve } from 'path';
import { buildReplay } from '../../web/src/replay';

const PORT = 3299;
const URL = `http://localhost:${PORT}`;
const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/cardgame_test';
const START = 50000;
let server: ChildProcess | null = null;

function startServer(extra: Record<string, string> = {}) {
  server = spawn('node', [resolve(__dirname, '../dist/main.js')], {
    env: {
      ...process.env, PORT: String(PORT), DATABASE_URL: DB, JWT_SECRET: 'test-secret', STARTING_CHIPS: String(START),
      TURN_SECONDS: '1.5', SIDESHOW_SECONDS: '1', BETWEEN_HANDS_MS: '150', BOT_THINK_MIN_MS: '10', BOT_THINK_MAX_MS: '40',
      DISCONNECT_GRACE_MS: '60000', WEB_DIST: '/nonexistent', ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  server.stdout!.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  return waitFor(async () => (await fetch(`${URL}/api/health`).then((r) => r.ok).catch(() => false)), 15000);
}
async function stopServer(signal: NodeJS.Signals = 'SIGTERM') {
  if (!server) return;
  const s = server; server = null;
  await new Promise<void>((r) => { s.once('exit', () => r()); s.kill(signal); });
}
async function waitFor(fn: () => boolean | Promise<boolean>, ms = 10000, step = 25) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, step)); }
  throw new Error('timed out waiting');
}
async function api(path: string, body?: unknown, token?: string) {
  const r = await fetch(`${URL}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || 'api error');
  return j;
}

interface Player {
  name: string; token: string; socket: Socket; state: any; states: any[];
  emit: (ev: string, b?: any) => Promise<any>;
  auto: boolean; lastTurnKey: string; seenCount: number;
}
let counter = 0;
async function newPlayer(prefix: string): Promise<Player> {
  const name = `${prefix}${Date.now() % 100000}${counter++}`.slice(0, 16);
  const { token } = await api('auth/register', { username: name, password: 'password1' });
  return connect(name, token);
}
async function connect(name: string, token: string): Promise<Player> {
  const socket = io(URL, { auth: { token }, transports: ['websocket'], reconnection: false });
  const p: Player = {
    name, token, socket, state: null, states: [], auto: false, lastTurnKey: '', seenCount: 0,
    emit: (ev, b) => new Promise((res, rej) => socket.timeout(5000).emit(ev, b, (err: any, r: any) => (err ? rej(err) : res(r)))),
  };
  socket.on('table:state', (s) => { p.state = s; p.states.push(s); if (p.states.length > 200) p.states.shift(); if (p.auto) autoPlay(p); });
  await new Promise<void>((r, j) => { socket.once('connect', () => r()); socket.once('connect_error', j); });
  return p;
}
const rnd = (n: number) => Math.floor(Math.random() * n);

/** Random but legal play, driven by each state update. */
/** Fire-and-forget emit for the auto player (sockets may close mid-test). */
function fire(p: Player, ev: string, b?: any) { return p.emit(ev, b).catch(() => undefined); }

function autoPlay(p: Player) {
  const s = p.state; if (!s || s.you.seat === null) return;
  const tableId = s.id;
  const me = s.seats[s.you.seat];
  if (me?.sittingOut && !p.lastTurnKey.startsWith('refill') && !s.you.pendingTopUp) {
    // Busted or timed out: buy back in and play on, like a person would.
    p.lastTurnKey = 'refill' + s.handNo;
    const need = Math.max(0, s.settings.minBuyIn - me.stack);
    (need > 0 ? fire(p, 'table:topup', { tableId, amount: need }) : Promise.resolve())
      .then(() => fire(p, 'table:sitout', { tableId, out: false }));
    return;
  }
  if (!s.hand) return;
  if (s.game === 'teenpatti') {
    if (s.you.canSee && rnd(5) === 0) { fire(p, 'tp:see', { tableId }); }
    if (s.you.sideShowAsk) {
      const key = `${s.handNo}:ss:${s.hand.deadline}`;
      if (p.lastTurnKey === key) return; p.lastTurnKey = key;
      setTimeout(() => fire(p, 'tp:sideshow-answer', { tableId, accept: rnd(2) === 0 }), rnd(30));
      return;
    }
    const l = s.you.teenpatti; if (!l) return;
    const key = `${s.handNo}:${s.hand.deadline}`;
    if (p.lastTurnKey === key) return; p.lastTurnKey = key;
    const r = rnd(20);
    const type = r === 0 ? 'pack' : r === 1 && l.show ? 'show' : r < 4 && l.sideshow ? 'sideshow' : r < 9 && l.raise ? 'raise' : 'chaal';
    // Now and then let the clock run out instead of acting.
    if (rnd(40) === 0) return;
    setTimeout(() => fire(p, 'tp:act', { tableId, type }), rnd(30));
  } else {
    const l = s.you.holdem; if (!l) return;
    const key = `${s.handNo}:${s.hand.deadline}`;
    if (p.lastTurnKey === key) return; p.lastTurnKey = key;
    if (rnd(40) === 0) return;
    const r = rnd(10);
    let a: any;
    if (r === 0) a = { type: 'fold' };
    else if (r < 3 && l.raise) a = { type: 'raise', amount: l.minRaiseTo + rnd(Math.max(1, Math.floor((l.maxRaiseTo - l.minRaiseTo) / 4))) };
    else if (r === 3) a = { type: 'allin' };
    else a = { type: l.check ? 'check' : 'call' };
    setTimeout(() => fire(p, 'holdem:act', { tableId, ...a }), rnd(30));
  }
}

async function totalChips(): Promise<number> {
  const c = new Client({ connectionString: DB }); await c.connect();
  const r = await c.query('select coalesce(sum(chips),0) + (select coalesce(sum(stack),0) from seats) as t, count(*) as n from users');
  const bonus = await c.query("select coalesce(sum(delta),0) as b from ledger where reason in ('daily-bonus','refill','welcome')");
  // Hands against bots move chips to and from the house; every hand's net is saved, so it all balances.
  const net = await c.query('select coalesce(sum(net),0) as n from hand_players');
  await c.end();
  return Number(r.rows[0].t) - Number(bonus.rows[0].b) - Number(net.rows[0].n);
}
async function query(sql: string, params: unknown[] = []) {
  const c = new Client({ connectionString: DB }); await c.connect();
  const r = await c.query(sql, params); await c.end(); return r.rows;
}

beforeAll(async () => {
  try { execSync(`psql "${DB}" -c "drop table if exists hand_players, hands, ledger, seats, friendships, users, table_state cascade"`, { stdio: 'ignore' }); } catch { /* fresh db */ }
  await startServer();
}, 30000);
afterAll(async () => { await stopServer(); });

/** Humans only (bots hold house chips), so wallets + seats must equal everything ever granted. */
async function expectChipsConserved() { expect(await totalChips()).toBe(0); }

describe('Hold\'em with four people', () => {
  it('plays many hands, keeps cards private, conserves chips and saves history', async () => {
    const ps = await Promise.all([0, 1, 2, 3].map(() => newPlayer('he')));
    const created = await ps[0].emit('table:create', { game: 'holdem', bigBlind: 20, bots: false });
    expect(created.ok).toBe(true);
    const { tableId, code } = created.data;
    for (const [i, p] of ps.entries()) {
      const w = await p.emit('table:watch', i === 0 ? { tableId } : { code });
      expect(w.ok).toBe(true);
      p.auto = true;
      const sit = await p.emit('table:sit', { tableId, seat: i * 1, buyIn: 800 + i * 600 });
      expect(sit.ok, sit.error).toBe(true);
    }
    // A second seat or an out-of-range buy-in is refused.
    expect((await ps[0].emit('table:sit', { tableId, seat: 5, buyIn: 1000 })).ok).toBe(false);

    await waitFor(() => ps.every((p) => (p.state?.handNo ?? 0) >= 25), 120000, 50);

    // Privacy: no state ever showed another player's cards unless they were revealed at showdown.
    for (const p of ps) for (const s of p.states) for (const seat of s.seats) {
      if (!seat || seat.seat === s.you.seat || !seat.cards) continue;
      expect(s.result?.revealed?.[seat.seat]).toBeTruthy();
    }
    for (const p of ps) { p.auto = false; await p.emit('table:leave', { tableId }); }
    await waitFor(async () => (await query('select count(*)::int as n from seats'))[0].n === 0, 20000);
    await expectChipsConserved();
    const hist = await api('history', undefined, ps[0].token);
    expect(hist.length).toBeGreaterThan(10);
    expect(hist[0].summary.game).toBe('holdem');
    const stats = await api('stats', undefined, ps[1].token);
    expect(stats[0].hands).toBeGreaterThan(10);
    // History never leaks other players' hidden cards.
    for (const h of hist) for (const pl of h.summary.players) {
      expect(pl.userId).toBeUndefined();
      if (pl.cards) expect(pl.revealed || pl.you).toBe(true);
    }
    for (const p of ps) p.socket.close();
  }, 180000);
});

describe('Teen Patti with three people', () => {
  it('plays many hands including side shows and shows, and conserves chips', async () => {
    const ps = await Promise.all([0, 1, 2].map(() => newPlayer('tp')));
    const created = await ps[0].emit('table:create', { game: 'teenpatti', boot: 10, bots: false });
    const { tableId } = created.data;
    const minBuyIn = 10 * 512 + 2 * 10 * 32 + 10;
    for (const [i, p] of ps.entries()) {
      await p.emit('table:watch', { tableId });
      p.auto = true;
      const r = await p.emit('table:sit', { tableId, seat: i, buyIn: minBuyIn + i * 1000 });
      expect(r.ok, r.error).toBe(true);
    }
    expect((await ps[0].emit('tp:act', { tableId, type: 'chaal' })).ok).toBeDefined();
    await waitFor(() => ps.every((p) => (p.state?.handNo ?? 0) >= 25), 120000, 50);
    const logs = await query("select summary->'log' as log, summary->>'reason' as reason from hands where game='teenpatti'");
    const types = new Set(logs.flatMap((r: any) => r.log.map((e: any) => e.type)));
    for (const t of ['boot', 'chaal', 'raise', 'pack', 'see', 'sideshow']) expect(types.has(t), t).toBe(true);
    expect(types.has('sideshow-accept') || types.has('sideshow-deny')).toBe(true);
    expect(new Set(logs.map((r: any) => r.reason)).has('fold')).toBe(true);
    // A blind player never received their own cards before seeing them.
    for (const p of ps) for (const s of p.states) {
      const me = s.seats[s.you.seat];
      if (me && me.inHand && !me.seen && !s.result) expect(me.cards).toBeNull();
    }
    for (const p of ps) { p.auto = false; await p.emit('table:leave', { tableId }); }
    await waitFor(async () => (await query('select count(*)::int as n from seats'))[0].n === 0, 20000);
    await expectChipsConserved();
    for (const p of ps) p.socket.close();
  }, 180000);
});

describe('Seamless play', () => {
  it('reconnects mid-hand with the same cards, and auto-folds an absent player', async () => {
    const a = await newPlayer('rc'); const b = await newPlayer('rc');
    const { data } = await a.emit('table:create', { game: 'holdem', bigBlind: 20, bots: false });
    const tableId = data.tableId;
    await a.emit('table:watch', { tableId }); await b.emit('table:watch', { tableId });
    await a.emit('table:sit', { tableId, seat: 0, buyIn: 2000 });
    await b.emit('table:sit', { tableId, seat: 1, buyIn: 2000 });
    await waitFor(() => a.state?.hand && a.state.seats[0].cards?.length === 2);
    const myCards = a.state.seats[0].cards;
    const hand = a.state.handNo;
    a.socket.close();
    await waitFor(() => b.state.seats[0]?.connected === false);
    const a2 = await connect(a.name, a.token);
    await waitFor(() => a2.state !== null);
    if (a2.state.handNo === hand && a2.state.hand) expect(a2.state.seats[0].cards).toEqual(myCards);
    expect(a2.state.seats[0].connected).toBe(true);
    // Now let a's clock run out twice: a gets sat out, and hands stop when only b is left playing.
    b.auto = true;
    await waitFor(() => b.state.seats[0]?.sittingOut === true, 30000);
    const r = await a2.emit('table:sitout', { tableId, out: false });
    expect(r.ok).toBe(true);
    b.auto = false;
    await a2.emit('table:leave', { tableId }); await b.emit('table:leave', { tableId });
    await waitFor(async () => (await query('select count(*)::int as n from seats'))[0].n === 0, 20000);
    await expectChipsConserved();
    a2.socket.close(); b.socket.close();
  }, 60000);

  it('fills empty seats with bots for a lone player and plays', async () => {
    const p = await newPlayer('bot');
    await p.emit('table:watch', { tableId: 'tp-chai' });
    const minBuyIn = 10 * 512 + 2 * 10 * 32 + 10;
    p.auto = true;
    expect((await p.emit('table:sit', { tableId: 'tp-chai', seat: 0, buyIn: minBuyIn })).ok).toBe(true);
    await waitFor(() => p.state.seats.filter((x: any) => x?.isBot).length >= 1);
    await waitFor(() => (p.state?.handNo ?? 0) >= 5, 60000);
    p.auto = false;
    await p.emit('table:leave', { tableId: 'tp-chai' });
    await waitFor(() => p.state.seats.every((x: any) => !x), 20000);
    await expectChipsConserved();
    p.socket.close();
  }, 90000);

  it('relays voice and video signalling between two people at a table', async () => {
    const a = await newPlayer('av'); const b = await newPlayer('av');
    const { data } = await a.emit('table:create', { game: 'teenpatti', bots: false });
    await a.emit('table:watch', { tableId: data.tableId }); await b.emit('table:watch', { tableId: data.tableId });
    const j1 = await a.emit('rtc:join', { tableId: data.tableId, mic: true, cam: false });
    expect(j1.data.peers).toEqual([]);
    const joined = new Promise<any>((r) => a.socket.once('rtc:peer-joined', r));
    const j2 = await b.emit('rtc:join', { tableId: data.tableId, mic: true, cam: true, wantVideo: false });
    expect(j2.data.you).toBeTruthy();
    expect(j2.data.peers[0].wantVideo).toBe(true);
    expect(j2.data.peers.map((x: any) => x.name)).toEqual([a.name]);
    expect((await joined).name).toBe(b.name);
    expect((await joined).wantVideo).toBe(false);
    const got = new Promise<any>((r) => a.socket.once('rtc:signal', r));
    const bId = (await joined).userId;
    const aId = j2.data.peers[0].userId;
    await b.emit('rtc:signal', { to: aId, data: { kind: 'offer', sdp: 'x' } });
    expect((await got).from).toBe(bId);
    expect((await b.emit('rtc:signal', { to: aId, data: { kind: 'evil' } })).ok).toBe(false);
    const left = new Promise<any>((r) => a.socket.once('rtc:peer-left', r));
    b.socket.close();
    expect((await left).userId).toBe(bId);
    a.socket.close();
  }, 30000);
});

describe('Teen Patti modes', () => {
  for (const variant of ['muflis', 'ak47', 'joker']) {
    it(`plays ${variant} hands at a private table and conserves chips`, async () => {
      const ps = await Promise.all([0, 1, 2].map(() => newPlayer('md')));
      const { data } = await ps[0].emit('table:create', { game: 'teenpatti', boot: 10, bots: false, variant });
      for (const [i, p] of ps.entries()) {
        await p.emit('table:watch', { code: data.code });
        await waitFor(() => !!p.state, 5000);
        expect(p.state.settings.variant).toBe(variant);
        p.auto = true;
        expect((await p.emit('table:sit', { tableId: data.tableId, seat: i, buyIn: p.state.settings.minBuyIn * 2 })).ok).toBe(true);
      }
      await waitFor(() => (ps[0].state?.handNo ?? 0) >= 8, 60000);
      const withHand = ps[0].states.filter((x) => x.hand);
      if (variant === 'joker') expect(withHand.every((x) => typeof x.hand.joker === 'string')).toBe(true);
      else expect(withHand.every((x) => x.hand.joker === null)).toBe(true);
      for (const p of ps) { p.auto = false; await p.emit('table:leave', { tableId: data.tableId }); }
      await waitFor(async () => (await query('select count(*)::int as n from seats where table_id=$1', [data.tableId]))[0].n === 0, 20000);
      await expectChipsConserved();
      const hist = await api('history', undefined, ps[0].token);
      expect(hist[0].summary.variant).toBe(variant);
      for (const p of ps) p.socket.close();
    }, 90000);
  }
  it('lists a mode on the lobby only for Teen Patti, and refuses an unknown mode quietly', async () => {
    const p = await newPlayer('md');
    const { data } = await p.emit('table:create', { game: 'teenpatti', variant: 'nonsense' });
    await p.emit('table:watch', { tableId: data.tableId }); await waitFor(() => !!p.state, 5000);
    expect(p.state.settings.variant).toBe('classic');
    p.socket.close();
  }, 30000);
});

describe('Emoji reactions', () => {
  it('shows a reaction to everyone at the table, from the right seat, and refuses others', async () => {
    const a = await newPlayer('em'); const b = await newPlayer('em');
    const { data } = await a.emit('table:create', { game: 'holdem', bigBlind: 20, bots: false });
    await a.emit('table:watch', { tableId: data.tableId }); await b.emit('table:watch', { tableId: data.tableId });
    await a.emit('table:sit', { tableId: data.tableId, seat: 3, buyIn: 2000 });
    const got = new Promise<any>((r) => b.socket.once('table:reaction', r));
    expect((await a.emit('table:react', { tableId: data.tableId, emoji: '🔥' })).ok).toBe(true);
    const r = await got;
    expect(r.emoji).toBe('🔥'); expect(r.seat).toBe(3); expect(r.name).toBe(a.name);
    expect((await a.emit('table:react', { tableId: data.tableId, emoji: '👏' })).ok).toBe(false); // too fast
    await new Promise((x) => setTimeout(x, 1300));
    expect((await a.emit('table:react', { tableId: data.tableId, emoji: '<script>' })).ok).toBe(false);
    // A watcher can react too, from no seat.
    const got2 = new Promise<any>((r2) => a.socket.once('table:reaction', r2));
    expect((await b.emit('table:react', { tableId: data.tableId, emoji: '☕' })).ok).toBe(true);
    expect((await got2).seat).toBeNull();
    await a.emit('table:leave', { tableId: data.tableId });
    a.socket.close(); b.socket.close();
  }, 30000);
});

describe('Hand replay', () => {
  it('rebuilds every saved hand step by step, matching the saved pot and results', async () => {
    const ps = await Promise.all([0, 1, 2].map(() => newPlayer('rp')));
    for (const game of ['holdem', 'teenpatti'] as const) {
      const { data } = await ps[0].emit('table:create', { game, bigBlind: 20, boot: 10, bots: false });
      for (const [i, p] of ps.entries()) {
        await p.emit('table:watch', { code: data.code }); await waitFor(() => !!p.state && p.state.id === data.tableId, 5000);
        p.auto = true;
        await p.emit('table:sit', { tableId: data.tableId, seat: i, buyIn: game === 'holdem' ? 2000 : p.state.settings.minBuyIn * 2 });
      }
      await waitFor(() => (ps[0].state?.handNo ?? 0) >= 8, 60000);
      for (const p of ps) { p.auto = false; await p.emit('table:leave', { tableId: data.tableId }); }
      await waitFor(async () => (await query('select count(*)::int as n from seats where table_id=$1', [data.tableId]))[0].n === 0, 20000);
    }
    const hist = await api('history', undefined, ps[1].token);
    expect(hist.length).toBeGreaterThan(10);
    for (const h of hist) {
      const steps = buildReplay(h.summary);
      const last = steps[steps.length - 1];
      expect(last.final).toBe(true);
      expect(last.pot).toBe(h.summary.pot);
      for (const p of last.players) {
        expect(p.stack).toBe(p.startStack! + p.net);
        const saved = h.summary.players.find((x: any) => x.seat === p.seat);
        if (!saved.you && !saved.revealed) expect(p.cards).toBeNull();
      }
      // Before the end, only your own cards show.
      for (const st of steps.slice(0, -1)) for (const p of st.players) if (!p.you) expect(p.cards).toBeNull();
      // Pot only grows, and the board only grows, step by step.
      for (let k = 1; k < steps.length; k++) {
        expect(steps[k].pot).toBeGreaterThanOrEqual(steps[k - 1].pot);
        expect(steps[k].board.length).toBeGreaterThanOrEqual(steps[k - 1].board.length);
      }
      if (h.game === 'holdem') expect(last.board).toEqual(h.summary.board);
    }
    for (const p of ps) p.socket.close();
  }, 150000);
});

describe('Friends, invites and weekly rankings', () => {
  it('adds friends, shows who is online, invites to a table and ranks the week', async () => {
    const a = await newPlayer('fr'); const b = await newPlayer('fr'); const c = await newPlayer('fr');
    const changed = new Promise<any>((r) => b.socket.once('friends:changed', r));
    expect((await api('friends/request', { username: b.name.toUpperCase() }, a.token)).result).toBe('requested');
    expect((await changed).kind).toBe('request');
    await expect(api('friends/request', { username: b.name }, a.token)).rejects.toThrow('already sent');
    await expect(api('friends/request', { username: 'nobody-here-x' }, a.token)).rejects.toThrow('No player');
    let lb = await api('friends', undefined, b.token);
    expect(lb.incoming.map((x: any) => x.username)).toEqual([a.name]);
    await api('friends/respond', { userId: lb.incoming[0].userId, accept: true }, b.token);
    const la = await api('friends', undefined, a.token);
    expect(la.friends.map((x: any) => [x.username, x.online])).toEqual([[b.name, true]]);
    // Both asking each other at once makes friends without a second step.
    await api('friends/request', { username: a.name }, c.token);
    expect((await api('friends/request', { username: c.name }, a.token)).result).toBe('accepted');

    // Play some hands together at a private table.
    const { data } = await a.emit('table:create', { game: 'holdem', bigBlind: 20, bots: false });
    await a.emit('table:watch', { tableId: data.tableId });
    // Invites: only to friends who are online, and the friend gets the table.
    const inv = new Promise<any>((r) => b.socket.once('invite', r));
    expect((await a.emit('friend:invite', { userId: la.friends[0].userId })).ok).toBe(true);
    const got = await inv;
    expect(got.table.tableId).toBe(data.tableId); expect(got.from.username).toBe(a.name);
    expect((await a.emit('friend:invite', { userId: la.friends[0].userId })).ok).toBe(false); // too soon
    const meC = await api('me', undefined, c.token);
    const meA = await api('me', undefined, a.token);
    expect((await b.emit('friend:invite', { userId: meC.user.id })).ok).toBe(false); // b is not at a table
    await b.emit('table:watch', { tableId: data.tableId });
    expect((await b.emit('friend:invite', { userId: meC.user.id })).ok).toBe(false); // not friends
    await a.emit('table:sit', { tableId: data.tableId, seat: 0, buyIn: 2000 });
    await b.emit('table:sit', { tableId: data.tableId, seat: 1, buyIn: 2000 });
    a.auto = true; b.auto = true;
    await waitFor(() => (a.state?.handNo ?? 0) >= 6, 30000);
    // A friend at a private table shows only as "at a private table".
    const lb2 = await api('friends', undefined, b.token);
    expect(lb2.friends[0].table).toBeNull(); expect(lb2.friends[0].atPrivateTable).toBe(true);
    a.auto = false; b.auto = false;
    await a.emit('table:leave', { tableId: data.tableId }); await b.emit('table:leave', { tableId: data.tableId });
    await waitFor(async () => (await query('select count(*)::int as n from seats where table_id=$1', [data.tableId]))[0].n === 0, 15000);

    const week = await api('leaderboard?period=week&scope=friends', undefined, a.token);
    expect(week.since).toBeTruthy();
    const names = week.rows.map((r: any) => r.username);
    expect(names).toContain(a.name); expect(names).toContain(b.name);
    const nets = week.rows.filter((r: any) => [a.name, b.name].includes(r.username)).map((r: any) => r.net);
    expect(nets[0] + nets[1]).toBe(0); // only these two played: what one won the other lost
    for (const r of week.rows) expect([a.name, b.name, c.name]).toContain(r.username);
    const everyone = await api('leaderboard?period=all&scope=everyone', undefined, a.token);
    expect(everyone.rows.length).toBeGreaterThanOrEqual(3);
    expect(Array.isArray(await api('leaderboard'))).toBe(true); // older clients

    expect((await api('me', undefined, a.token)).lastTable.tableId).toBe(data.tableId);
    const recent = await api('recent-players', undefined, a.token);
    expect(recent[0].username).toBe(b.name); expect(recent[0].status).toBe('friend');
    void meA;
    await api('friends/remove', { userId: la.friends[0].userId }, a.token);
    expect((await api('friends', undefined, b.token)).friends.length).toBe(0);
    for (const p of [a, b, c]) p.socket.close();
    await waitFor(async () => !(await api('friends', undefined, c.token)).friends[0]?.online, 5000);
  }, 90000);
});

async function seatsLeft() { return (await query('select count(*)::int as n from seats'))[0].n as number; }

describe('Restarts', () => {
  it('carries a hand in progress on through a redeploy (graceful stop)', async () => {
    const a = await newPlayer('rs'); const b = await newPlayer('rs');
    const { data } = await a.emit('table:create', { game: 'holdem', bigBlind: 20, bots: false });
    await a.emit('table:watch', { tableId: data.tableId }); await b.emit('table:watch', { code: data.code });
    await a.emit('table:sit', { tableId: data.tableId, seat: 0, buyIn: 3000 });
    await b.emit('table:sit', { tableId: data.tableId, seat: 1, buyIn: 3000 });
    a.auto = true; b.auto = true;
    await waitFor(() => (a.state?.handNo ?? 0) >= 3, 30000);
    // Stop playing so the hand is still running when the server goes down.
    a.auto = false; b.auto = false;
    await waitFor(() => !!a.state?.hand, 10000);
    const before = a.state;
    const myCards = before.seats[before.you.seat].cards;
    const potBefore = before.hand.pot;
    await stopServer('SIGTERM');
    a.socket.close(); b.socket.close();
    await startServer({ TURN_SECONDS: '5' });
    const a2 = await connect(a.name, a.token); const b2 = await connect(b.name, b.token);
    await waitFor(() => !!a2.state && !!b2.state, 10000);
    // Same table by code, same hand, same cards and pot.
    expect((await a2.emit('table:watch', { code: data.code })).ok).toBe(true);
    expect(a2.state.handNo).toBe(before.handNo);
    expect(a2.state.hand).toBeTruthy();
    expect(a2.state.seats[a2.state.you.seat].cards).toEqual(myCards);
    expect(a2.state.hand.pot).toBe(potBefore);
    // Nobody else's cards leak after a restore either.
    expect(b2.state.seats[a2.state.you.seat].cards).toBeNull();
    expect(await seatsLeft()).toBe(2);
    // Play carries on.
    a2.auto = true; b2.auto = true; autoPlay(a2); autoPlay(b2);
    await waitFor(() => (a2.state?.handNo ?? 0) >= before.handNo + 3, 30000);
    a2.auto = false; b2.auto = false;
    await a2.emit('table:leave', { tableId: data.tableId }); await b2.emit('table:leave', { tableId: data.tableId });
    await waitFor(async () => (await seatsLeft()) === 0, 15000);
    await expectChipsConserved();
    a2.socket.close(); b2.socket.close();
    await stopServer(); await startServer();
  }, 90000);

  it('keeps tables and chips through a crash (no time to save)', async () => {
    const a = await newPlayer('cr'); const b = await newPlayer('cr');
    const { data } = await a.emit('table:create', { game: 'teenpatti', boot: 10, bots: false });
    await a.emit('table:watch', { tableId: data.tableId }); await b.emit('table:watch', { tableId: data.tableId });
    await waitFor(() => !!a.state, 5000);
    const min = a.state.settings.minBuyIn;
    await a.emit('table:sit', { tableId: data.tableId, seat: 0, buyIn: min * 2 });
    await b.emit('table:sit', { tableId: data.tableId, seat: 1, buyIn: min * 2 });
    a.auto = true; b.auto = true;
    await waitFor(() => (a.state?.handNo ?? 0) >= 4, 30000);
    await stopServer('SIGKILL');
    a.socket.close(); b.socket.close();
    await startServer();
    await expectChipsConserved();
    const a2 = await connect(a.name, a.token); const b2 = await connect(b.name, b.token);
    await waitFor(() => !!a2.state && !!b2.state, 10000);
    expect((await a2.emit('table:watch', { code: data.code })).ok).toBe(true);
    a2.auto = true; b2.auto = true; autoPlay(a2); autoPlay(b2);
    const n = a2.state.handNo;
    await waitFor(() => (a2.state?.handNo ?? 0) >= n + 3, 30000);
    a2.auto = false; b2.auto = false;
    await a2.emit('table:leave', { tableId: data.tableId }); await b2.emit('table:leave', { tableId: data.tableId });
    await waitFor(async () => (await seatsLeft()) === 0, 15000);
    await expectChipsConserved();
    a2.socket.close(); b2.socket.close();
  }, 90000);

  it('returns chips nobody holds after a restart', async () => {
    const p = await newPlayer('or');
    const { token } = p;
    p.socket.close();
    const me = await api('me', undefined, token);
    await query('update users set chips = chips - 500 where id=$1', [me.user.id]);
    await query("insert into seats(user_id, table_id, stack) values ($1, 'gone-table', 500)", [me.user.id]);
    await stopServer(); await startServer();
    // Health answers before the tables are back, so wait for the refund.
    await waitFor(async () => (await query('select count(*)::int as n from seats where user_id=$1', [me.user.id]))[0].n === 0, 10000);
    expect((await api('me', undefined, token)).chips).toBe(me.chips);
    await expectChipsConserved();
  }, 60000);
});
