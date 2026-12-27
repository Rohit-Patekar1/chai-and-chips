import { describe, it, expect } from 'vitest';
import { TeenPattiHand, teenPattiMinStack, newDeck } from '../src';

function deckFor(hands: string[][], dealerIndex: number): string[] {
  const n = hands.length; const top: string[] = [];
  for (let r = 0; r < 3; r++) for (let k = 1; k <= n; k++) top.push(hands[(dealerIndex + k) % n][r]);
  return [...top, ...newDeck().filter((c) => !top.includes(c))];
}
const MIN = teenPattiMinStack(10, 320, 5120);
const players = (n: number, stack = MIN) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, seat: i + 1, stack }));
const cfg = (n: number, extra: Record<string, unknown> = {}) => ({ boot: 10, chaalLimit: 320, potLimit: 5120, dealerSeat: 1, players: players(n), ...extra });

describe('Teen Patti setup', () => {
  it('everyone posts the boot, gets 3 cards, starts blind; player after dealer acts first', () => {
    const h = new TeenPattiHand(cfg(4));
    expect(h.pot).toBe(40);
    for (const p of h.players) { expect(p.cards.length).toBe(3); expect(p.seen).toBe(false); }
    expect(h.currentPlayer()!.id).toBe('p1');
  });
  it('refuses players below the minimum stack', () => {
    expect(() => new TeenPattiHand({ ...cfg(3), players: players(3, MIN - 1) })).toThrow();
  });
});

describe('Teen Patti betting', () => {
  it('blind bets 1x/2x the stake; seen bets 2x/4x; stake follows the last bet', () => {
    const h = new TeenPattiHand(cfg(3));
    let l = h.legalActions('p1')!;
    expect([l.chaalAmount, l.raiseAmount]).toEqual([10, 20]);
    h.act('p1', { type: 'raise' }); // blind 20 → stake 20
    expect(h.stake).toBe(20);
    h.see('p2');
    l = h.legalActions('p2')!;
    expect([l.chaalAmount, l.raiseAmount]).toEqual([40, 80]);
    h.act('p2', { type: 'chaal' }); // seen 40 → stake 20
    expect(h.stake).toBe(20);
    l = h.legalActions('p0')!;
    expect([l.chaalAmount, l.raiseAmount]).toEqual([20, 40]);
    h.act('p0', { type: 'raise' }); // blind 40 → stake 40
    expect(h.stake).toBe(40);
    expect(h.pot).toBe(30 + 20 + 40 + 40);
  });
  it('stake never goes above the chaal limit', () => {
    const h = new TeenPattiHand(cfg(2, { chaalLimit: 40 }));
    h.act('p1', { type: 'raise' }); // 20
    h.act('p0', { type: 'raise' }); // 40
    const l = h.legalActions('p1')!;
    expect(l.chaalAmount).toBe(40); expect(l.raise).toBe(false);
    h.see('p1');
    const l2 = h.legalActions('p1')!;
    expect([l2.chaalAmount, l2.raiseAmount, l2.raise]).toEqual([80, 80, false]);
  });
  it('packing to one player ends the hand; the winner takes the pot', () => {
    const h = new TeenPattiHand(cfg(3));
    h.act('p1', { type: 'chaal' });
    h.act('p2', { type: 'pack' });
    h.act('p0', { type: 'pack' });
    expect(h.isOver).toBe(true);
    expect(h.result!.winners).toEqual(['p1']);
    expect(h.result!.net).toEqual({ p0: -10, p1: 20, p2: -10 });
    expect(h.result!.reason).toBe('fold');
  });
  it('a player can see cards out of turn, and not after packing', () => {
    const h = new TeenPattiHand(cfg(3));
    h.see('p0');
    expect(h.player('p0')!.seen).toBe(true);
    h.act('p1', { type: 'pack' });
    expect(() => h.see('p1')).toThrow();
  });
});

describe('Teen Patti show and side show', () => {
  it('show is only allowed with two players and the better hand wins', () => {
    const hands = [['2c', '7d', '9h'], ['Ac', 'Ad', 'Ah'], ['Kc', 'Qd', 'Jh']];
    const h = new TeenPattiHand(cfg(3, { deck: deckFor(hands, 0) }));
    expect(h.legalActions('p1')!.show).toBe(false);
    h.act('p1', { type: 'chaal' });
    h.act('p2', { type: 'pack' });
    const l = h.legalActions('p0')!;
    expect(l.show).toBe(true); expect(l.showAmount).toBe(10);
    h.act('p0', { type: 'show' });
    expect(h.result!.reason).toBe('show');
    expect(h.result!.winners).toEqual(['p1']);
    expect(h.result!.revealed.p1.handName).toBe('Trail');
  });
  it('a tied show splits the pot', () => {
    const hands = [['Ac', '5d', '3h'], ['Ad', '5c', '3s']];
    const h = new TeenPattiHand(cfg(2, { deck: deckFor(hands, 0) }));
    h.act('p1', { type: 'chaal' }); // 10
    h.act('p0', { type: 'show' }); // 10
    expect(h.result!.net).toEqual({ p0: 0, p1: 0 });
  });
  it('side show: accepted, lower hand packs; asker packs on a tie; denied continues', () => {
    // dealer p0; order p1,p2,p3,p0
    const hands = [['2c', '7d', '9h'], ['Ac', 'Ad', '4h'], ['Kc', 'Kd', '2h'], ['5c', '6d', '8s']];
    const h = new TeenPattiHand(cfg(4, { deck: deckFor(hands, 0) }));
    h.see('p1'); h.see('p2'); h.see('p3');
    h.act('p1', { type: 'chaal' }); // seen 20
    expect(h.legalActions('p2')!.sideshow).toBe(true);
    expect(h.legalActions('p2')!.sideshowTarget).toBe('p1');
    h.act('p2', { type: 'sideshow' });
    expect(h.pendingSideShow).toEqual({ from: 'p2', to: 'p1' });
    expect(h.legalActions('p3')).toBeNull();
    expect(() => h.answerSideShow('p3', true)).toThrow();
    h.answerSideShow('p1', true); // p1 AA beats p2 KK → p2 packs
    expect(h.player('p2')!.packed).toBe(true);
    expect(h.currentPlayer()!.id).toBe('p3');
    // p3 asks p1 (previous active), p1 denies
    h.act('p3', { type: 'sideshow' });
    h.answerSideShow('p1', false);
    expect(h.player('p3')!.packed).toBe(false);
    expect(h.currentPlayer()!.id).toBe('p0');
  });
  it('side show needs both players seen and more than two players', () => {
    const h = new TeenPattiHand(cfg(3));
    h.see('p2');
    h.act('p1', { type: 'chaal' }); // p1 blind
    expect(h.legalActions('p2')!.sideshow).toBe(false);
  });
  it('side show tie: the asker packs', () => {
    const hands = [['2c', '7d', '9h'], ['Ac', '5d', '3h'], ['Ad', '5c', '3s']];
    const h = new TeenPattiHand(cfg(3, { deck: deckFor(hands, 0) }));
    h.see('p1'); h.see('p2');
    h.act('p1', { type: 'chaal' });
    h.act('p2', { type: 'sideshow' });
    h.answerSideShow('p1', true);
    expect(h.player('p2')!.packed).toBe(true);
  });
  it('timeouts pack the player and deny a waiting side show', () => {
    const h = new TeenPattiHand(cfg(4));
    h.see('p1'); h.see('p2');
    h.act('p1', { type: 'chaal' });
    h.act('p2', { type: 'sideshow' });
    h.timeout();
    expect(h.pendingSideShow).toBeNull();
    expect(h.currentPlayer()!.id).toBe('p3');
    h.timeout();
    expect(h.player('p3')!.packed).toBe(true);
  });
  it('reaching the pot limit forces a show of all players left', () => {
    const hands = [['2c', '7d', '9h'], ['Ac', 'Ad', '4h'], ['Kc', 'Kd', 'Kh']];
    const h = new TeenPattiHand(cfg(3, { deck: deckFor(hands, 0), potLimit: 200 }));
    // stacks are large enough; keep raising blind
    let guard = 0;
    while (!h.isOver && guard++ < 100) h.act(h.currentPlayer()!.id, { type: 'raise' });
    expect(h.result!.reason).toBe('potlimit');
    expect(h.result!.winners).toEqual(['p2']);
    expect(Object.keys(h.result!.revealed).sort()).toEqual(['p0', 'p1', 'p2']);
  });
});

describe('Teen Patti random play keeps every chip accounted for', () => {
  const rnd = (n: number) => Math.floor(Math.random() * n);
  it('plays 5,000 random hands with 2-7 players, never running a stack below zero', () => {
    for (let t = 0; t < 5000; t++) {
      const n = 2 + rnd(6);
      const boot = 1 + rnd(20); const chaalLimit = boot * (1 + rnd(64)); const potLimit = boot * (2 + rnd(1024));
      const min = teenPattiMinStack(boot, chaalLimit, potLimit);
      const ps = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, seat: i + 1, stack: min + rnd(1000) }));
      const total = ps.reduce((s, p) => s + p.stack, 0);
      const h = new TeenPattiHand({ boot, chaalLimit, potLimit, dealerSeat: ps[rnd(n)].seat, players: ps });
      let guard = 0;
      while (!h.isOver) {
        if (++guard > 5000) throw new Error('hand did not end');
        for (const p of h.active()) if (!p.seen && rnd(8) === 0) h.see(p.id);
        if (h.pendingSideShow) { h.answerSideShow(h.pendingSideShow.to, rnd(2) === 0); continue; }
        const p = h.currentPlayer()!;
        const l = h.legalActions(p.id)!;
        const r = rnd(20);
        if (r === 0) h.act(p.id, { type: 'pack' });
        else if (r === 1 && l.show) h.act(p.id, { type: 'show' });
        else if (r === 2 && l.sideshow) h.act(p.id, { type: 'sideshow' });
        else if (r < 8 && l.raise) h.act(p.id, { type: 'raise' });
        else h.act(p.id, { type: 'chaal' });
      }
      expect(h.players.reduce((s, p) => s + p.stack, 0)).toBe(total);
      for (const p of h.players) expect(p.stack).toBeGreaterThanOrEqual(0);
      expect(new Set(h.players.flatMap((p) => p.cards)).size).toBe(3 * n);
    }
  });
});
