import { describe, it, expect } from 'vitest';
import { HoldemHand, TeenPattiHand } from '../src';

/** A hand saved part-way and rebuilt must play out exactly like one that was never saved. */
function seeded(seed: number) { let x = seed; return (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; }; }

describe('saving and restoring a hand', () => {
  it('Hold\'em carries on identically after a save at every step', () => {
    for (let game = 0; game < 300; game++) {
      const players = [0, 1, 2, 3].map((i) => ({ id: `p${i}`, seat: i * 2, stack: 400 + ((game * 37 + i * 91) % 900) }));
      const mk = () => new HoldemHand({ smallBlind: 5, bigBlind: 10, buttonSeat: players[game % 4].seat, players, rand: seeded(game + 1) });
      const a = mk(); let b = mk();
      const pick = seeded(game * 7 + 3);
      let steps = 0;
      while (!a.isOver && steps++ < 200) {
        b = HoldemHand.fromState(JSON.parse(JSON.stringify(b.toState())));
        const p = a.currentPlayer()!; const l = a.legalActions(p.id)!;
        const r = pick(10);
        const act = r === 0 ? { type: 'fold' as const } : r < 3 && l.raise ? { type: 'raise' as const, amount: l.minRaiseTo } : r === 3 ? { type: 'allin' as const } : { type: (l.check ? 'check' : 'call') as any };
        a.act(p.id, act); b.act(p.id, act);
        expect(b.toState()).toEqual(a.toState());
      }
      expect(a.isOver).toBe(true);
      expect(b.result).toEqual(a.result);
    }
  });

  it('Teen Patti carries on identically, side shows included', () => {
    for (let game = 0; game < 300; game++) {
      const players = [0, 1, 2, 3].map((i) => ({ id: `p${i}`, seat: i, stack: 20000 }));
      const mk = () => new TeenPattiHand({ boot: 10, chaalLimit: 320, potLimit: 5120, dealerSeat: game % 4, players, rand: seeded(game + 11) });
      const a = mk(); let b = mk();
      const pick = seeded(game * 13 + 5);
      let steps = 0;
      while (!a.isOver && steps++ < 300) {
        b = TeenPattiHand.fromState(JSON.parse(JSON.stringify(b.toState())));
        if (a.pendingSideShow) {
          const acc = pick(2) === 0; a.answerSideShow(a.pendingSideShow.to, acc); b.answerSideShow(b.pendingSideShow!.to, acc);
        } else {
          const p = a.currentPlayer()!;
          if (!p.seen && pick(4) === 0) { a.see(p.id); b.see(p.id); }
          const l = a.legalActions(p.id)!;
          const r = pick(20);
          const type = r === 0 ? 'pack' : r === 1 && l.show ? 'show' : r < 4 && l.sideshow ? 'sideshow' : r < 9 && l.raise ? 'raise' : 'chaal';
          a.act(p.id, { type } as any); b.act(p.id, { type } as any);
        }
        expect(b.toState()).toEqual(a.toState());
      }
      expect(a.isOver).toBe(true);
      expect(b.result).toEqual(a.result);
    }
  });
});
