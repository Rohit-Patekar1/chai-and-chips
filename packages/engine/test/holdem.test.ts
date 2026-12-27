import { describe, it, expect } from 'vitest';
import { HoldemHand, newDeck, HoldemLegal } from '../src';

/** Build a deck so that players (in seat order) get the given holes and then the board comes out. */
function deckFor(holes: string[][], buttonIndex: number, board: string[]): string[] {
  const n = holes.length; const top: string[] = [];
  for (let r = 0; r < 2; r++) for (let k = 1; k <= n; k++) top.push(holes[(buttonIndex + k) % n][r]);
  top.push(...board);
  const rest = newDeck().filter((c) => !top.includes(c));
  return [...top, ...rest];
}
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

describe('Hold\'em positions and blinds', () => {
  it('3 players: SB and BB left of the button, UTG (button) acts first preflop', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 3, stack: 1000 }, { id: 'c', seat: 5, stack: 1000 }] });
    expect(h.player('b')!.bet).toBe(5);
    expect(h.player('c')!.bet).toBe(10);
    expect(h.currentPlayer()!.id).toBe('a');
    expect(h.pot).toBe(15);
  });
  it('heads-up: button is the small blind, acts first preflop and last after the flop', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 2, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }] });
    expect(h.player('b')!.bet).toBe(5);
    expect(h.player('a')!.bet).toBe(10);
    expect(h.currentPlayer()!.id).toBe('b');
    h.act('b', { type: 'call' });
    // BB gets the option
    expect(h.currentPlayer()!.id).toBe('a');
    const l = h.legalActions('a')!;
    expect(l.check).toBe(true); expect(l.raise).toBe(true);
    h.act('a', { type: 'check' });
    expect(h.street).toBe('flop');
    expect(h.board.length).toBe(3);
    expect(h.currentPlayer()!.id).toBe('a');
  });
  it('rejects acting out of turn', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    expect(() => h.act('b', { type: 'call' })).toThrow();
  });
});

describe('Hold\'em raising rules', () => {
  it('minimum raise is the size of the last full raise', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    let l = h.legalActions('a')!;
    expect(l.minRaiseTo).toBe(20);
    expect(() => h.act('a', { type: 'raise', amount: 15 })).toThrow();
    h.act('a', { type: 'raise', amount: 50 }); // raise of 40
    l = h.legalActions('b')!;
    expect(l.callAmount).toBe(45);
    expect(l.minRaiseTo).toBe(90);
    h.act('b', { type: 'raise', amount: 90 });
    expect(h.legalActions('c')!.minRaiseTo).toBe(130);
  });
  it('a short all-in raise does not reopen betting for players who already acted', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 125 }] });
    // a is UTG/button, b SB, c BB
    h.act('a', { type: 'raise', amount: 100 }); // raise of 90
    h.act('b', { type: 'call' });
    h.act('c', { type: 'allin' }); // to 125: a 25 raise, less than 90 => incomplete
    const la = h.legalActions('a')!;
    expect(la.call).toBe(true); expect(la.callAmount).toBe(25);
    expect(la.raise).toBe(false);
    h.act('a', { type: 'call' });
    expect(h.legalActions('b')!.raise).toBe(false);
    h.act('b', { type: 'call' });
    expect(h.street).toBe('flop');
  });
  it('a player who has not acted may still raise over a short all-in', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }, { id: 'd', seat: 4, stack: 15 }] });
    // button a, sb b, bb c, d first to act
    h.act('d', { type: 'allin' }); // to 15, incomplete raise over 10
    expect(h.legalActions('a')!.raise).toBe(true);
    expect(h.legalActions('a')!.minRaiseTo).toBe(25);
  });
  it('cannot raise when everyone else is all-in', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 50 }] });
    h.act('a', { type: 'call' });
    h.act('b', { type: 'allin' });
    const l = h.legalActions('a')!;
    expect(l.raise).toBe(false); expect(l.callAmount).toBe(40);
  });
});

describe('Hold\'em pots and showdowns', () => {
  it('everyone folding to a raise gives the raiser the pot', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    h.act('a', { type: 'raise', amount: 30 });
    h.act('b', { type: 'fold' });
    h.act('c', { type: 'fold' });
    expect(h.isOver).toBe(true);
    expect(h.result!.showdown).toBe(false);
    expect(h.result!.net).toEqual({ a: 15, b: -5, c: -10 });
  });
  it('builds side pots with three all-ins of different sizes and pays each to the right player', () => {
    // seats: a (button) 100, b (sb) 300, c (bb) 600, d 1000
    const holes = [['Ah', 'Ad'], ['Kh', 'Kd'], ['Qh', 'Qd'], ['2c', '7d']];
    const board = ['3s', '8s', 'Js', '4d', '9h'];
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, deck: deckFor(holes, 0, board), players: [
      { id: 'a', seat: 1, stack: 100 }, { id: 'b', seat: 2, stack: 300 }, { id: 'c', seat: 3, stack: 600 }, { id: 'd', seat: 4, stack: 1000 }] });
    h.act('d', { type: 'raise', amount: 1000 });
    h.act('a', { type: 'allin' });
    h.act('b', { type: 'allin' });
    h.act('c', { type: 'allin' });
    expect(h.isOver).toBe(true);
    const pots = h.result!.pots;
    expect(pots.map((p) => p.amount)).toEqual([400, 600, 600, 400]);
    expect(pots.map((p) => p.winners)).toEqual([['a'], ['b'], ['c'], ['d']]);
    expect(h.result!.net).toEqual({ a: 300, b: 300, c: 0, d: -600 });
    expect(sum(h.result!.net)).toBe(0);
    expect(h.board.length).toBe(5);
  });
  it('rejects a raise below the minimum', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    expect(() => h.act('a', { type: 'raise', amount: 11 })).toThrow();
  });
  it('tie with an odd pot', () => {
    const holes = [['2c', '3d'], ['2d', '3c']];
    const board = ['As', 'Ks', 'Qs', 'Js', 'Ts'];
    // heads up, a is button/sb. b folds? no: make pot odd with a 5-chip sb completing then a 15 bet... use stacks.
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, deck: deckFor(holes, 0, board), players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 7 }] });
    // b (bb) posts 7 all-in. a (sb) has 5 in; currentBet 10.
    h.act('a', { type: 'call' }); // calls to 10
    expect(h.isOver).toBe(true);
    // pots: level 7 → 14 split 7/7; level 10: 3 returned to a.
    expect(h.result!.net).toEqual({ a: 0, b: 0 });
  });
  it('odd chip from a split goes left of the button', () => {
    const holes = [['2c', '3d'], ['2d', '3c'], ['4h', '5h']];
    const board = ['As', 'Ks', 'Qs', 'Js', 'Ts'];
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 3, deck: deckFor(holes, 2, board), players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    // button c(seat3) => sb a, bb b, c acts first
    h.act('c', { type: 'fold' });
    h.act('a', { type: 'raise', amount: 21 }); // a puts 21 total
    h.act('b', { type: 'call' }); // b 21. pot = 42 -> split 21/21, no odd chip. Use bets for odd pot:
    for (const st of ['flop', 'turn', 'river']) {
      expect(h.street).toBe(st);
      h.act('a', { type: 'check' }); h.act('b', { type: 'check' });
    }
    expect(h.result!.net).toEqual({ a: 0, b: 0, c: 0 });
    // Now with c folding after posting nothing; make odd: c limps 10 then folds to a raise.
    const h2 = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 3, deck: deckFor(holes, 2, board), players: [
      { id: 'a', seat: 1, stack: 1000 }, { id: 'b', seat: 2, stack: 1000 }, { id: 'c', seat: 3, stack: 1000 }] });
    h2.act('c', { type: 'raise', amount: 21 });
    h2.act('a', { type: 'raise', amount: 40 });
    h2.act('b', { type: 'call' });
    h2.act('c', { type: 'fold' });
    for (let i = 0; i < 3; i++) { h2.act('a', { type: 'check' }); h2.act('b', { type: 'check' }); }
    // pot 101: a gets 51 (first left of button), b 50
    expect(h2.result!.payouts.a).toBe(51);
    expect(h2.result!.payouts.b).toBe(50);
    expect(h2.result!.net).toEqual({ a: 11, b: 10, c: -21 });
  });
  it('the best hand wins at showdown and hands are revealed', () => {
    const holes = [['As', 'Ad'], ['Kc', 'Kd']];
    const board = ['Ks', '7h', '2d', '9c', '4s'];
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, deck: deckFor(holes, 0, board), players: [
      { id: 'a', seat: 1, stack: 500 }, { id: 'b', seat: 2, stack: 500 }] });
    h.act('a', { type: 'call' }); h.act('b', { type: 'check' });
    for (let i = 0; i < 3; i++) { h.act('b', { type: 'check' }); h.act('a', { type: 'check' }); }
    expect(h.result!.pots[0].winners).toEqual(['b']);
    expect(h.result!.revealed.b.handName).toBe('Three of a Kind');
    expect(h.result!.net).toEqual({ a: -10, b: 10 });
  });
  it('timeout checks when possible, otherwise folds', () => {
    const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: 1, players: [
      { id: 'a', seat: 1, stack: 500 }, { id: 'b', seat: 2, stack: 500 }] });
    h.timeout('a'); // a must call 5 → folds
    expect(h.isOver).toBe(true);
    expect(h.result!.net).toEqual({ a: -5, b: 5 });
  });
});

describe('Hold\'em random play keeps every chip accounted for', () => {
  function rnd(n: number) { return Math.floor(Math.random() * n); }
  it('plays 5,000 random hands with 2-9 players', () => {
    for (let t = 0; t < 5000; t++) {
      const n = 2 + rnd(8);
      const players = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, seat: i * 1 + 1, stack: 1 + rnd(400) }));
      const total = players.reduce((s, p) => s + p.stack, 0);
      const h = new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: players[rnd(n)].seat, players });
      let guard = 0;
      while (!h.isOver) {
        const p = h.currentPlayer()!;
        const l = h.legalActions(p.id) as HoldemLegal;
        const r = rnd(10);
        if (r === 0) h.act(p.id, { type: 'fold' });
        else if (r < 3 && l.raise) h.act(p.id, { type: 'raise', amount: l.minRaiseTo + rnd(l.maxRaiseTo - l.minRaiseTo + 1) });
        else if (r === 3) h.act(p.id, { type: 'allin' });
        else if (l.check) h.act(p.id, { type: 'check' });
        else h.act(p.id, { type: 'call' });
        if (++guard > 500) throw new Error('hand did not end');
      }
      const after = h.players.reduce((s, p) => s + p.stack, 0);
      expect(after).toBe(total);
      expect(sum(h.result!.net)).toBe(0);
      for (const p of h.players) expect(p.stack).toBeGreaterThanOrEqual(0);
      const potTotal = h.result!.pots.reduce((s, p) => s + p.amount, 0);
      expect(potTotal).toBe(h.players.reduce((s, p) => s + p.total, 0));
      const seen = new Set([...h.board, ...h.players.flatMap((p) => p.hole)]);
      expect(seen.size).toBe(h.board.length + 2 * n);
    }
  });
});
