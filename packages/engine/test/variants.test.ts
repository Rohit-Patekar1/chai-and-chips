import { describe, it, expect } from 'vitest';
import { evaluateTeenPatti, evaluateTeenPattiVariant, newDeck, TeenPattiHand, TEEN_PATTI_VARIANTS, rankOf } from '../src';

const v = (cards: string[], variant: any, jokerCard?: string) => evaluateTeenPattiVariant(cards, { variant, jokerCard });
function allHands(): string[][] {
  const d = newDeck(); const out: string[][] = [];
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++) out.push([d[a], d[b], d[c]]);
  return out;
}
const ALL = allHands();
function seeded(seed: number) { let x = seed; return (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; }; }

describe('Muflis (lowest hand wins)', () => {
  it('turns the whole classic ranking over', () => {
    for (let i = 0; i < 3000; i++) {
      const a = ALL[(i * 7919) % ALL.length]; const b = ALL[(i * 104729 + 13) % ALL.length];
      const ca = evaluateTeenPatti(a).score; const cb = evaluateTeenPatti(b).score;
      expect(Math.sign(v(a, 'muflis').score - v(b, 'muflis').score)).toBe(Math.sign(cb - ca));
    }
  });
  it('5-3-2 of mixed suits is the best hand and a trail of aces the worst', () => {
    const best = v(['5s', '3h', '2d'], 'muflis').score;
    const worst = v(['As', 'Ah', 'Ad'], 'muflis').score;
    for (const h of ALL) { const s = v(h, 'muflis').score; expect(s).toBeLessThanOrEqual(best); expect(s).toBeGreaterThanOrEqual(worst); }
  });
});

describe('AK47 (aces, kings, fours and sevens are wild)', () => {
  it('uses each wild card as the best possible card', () => {
    expect(v(['4s', '9h', '2c'], 'ak47').category).toBe(1); // pair of nines
    expect(v(['As', '9h', '9c'], 'ak47').name).toBe('Trail (wild)');
    expect(v(['Ks', 'Th', 'Jh'], 'ak47').category).toBe(4); // pure sequence (Q or 9 of hearts)
    expect(v(['As', 'Kh', '2c'], 'ak47').category).toBe(5); // two wild: trail of twos
    expect(v(['As', 'Kh', '2c'], 'ak47').score).toBe(evaluateTeenPatti(['2s', '2h', '2d']).score);
    expect(v(['As', 'Kh', '7c'], 'ak47').score).toBe(evaluateTeenPatti(['As', 'Ah', 'Ad']).score); // three wild
    expect(v(['9s', 'Th', '2c'], 'ak47').wild).toBe(0);
  });
  it('a wild card never makes a hand worse, and every hand is at least as good as its best real-card hand', () => {
    for (const h of ALL) {
      const w = v(h, 'ak47');
      expect(w.score).toBeGreaterThanOrEqual(evaluateTeenPatti(h).score);
      // Brute force agrees for one wild card.
      const wild = h.filter((c) => [14, 13, 4, 7].includes(rankOf(c)));
      if (wild.length === 1) {
        const fixed = h.filter((c) => !wild.includes(c));
        let best = 0; for (const c of newDeck()) best = Math.max(best, evaluateTeenPatti([...fixed, c]).score);
        expect(w.score).toBe(best);
      }
    }
  });
});

describe('Joker mode', () => {
  it('makes every card of the joker\'s rank wild', () => {
    expect(v(['6s', '6h', 'Qd'], 'joker', '6c').category).toBe(5); // two jokers: trail of queens
    expect(v(['6s', 'Qh', 'Qd'], 'joker', '6c').category).toBe(5);
    expect(v(['6s', 'Qh', 'Qd'], 'joker', '9c').category).toBe(1);
  });
  it('deals a face-up joker that is in nobody\'s hand, and plays out with chips conserved', () => {
    for (const variant of TEEN_PATTI_VARIANTS) {
      for (let game = 0; game < 400; game++) {
        const players = [0, 1, 2, 3, 4].map((i) => ({ id: `p${i}`, seat: i, stack: 20000 }));
        const h = new TeenPattiHand({ boot: 10, chaalLimit: 320, potLimit: 5120, dealerSeat: game % 5, players, rand: seeded(game * 31 + 7), variant });
        if (variant === 'joker') {
          expect(h.jokerCard).toBeTruthy();
          for (const p of h.players) expect(p.cards).not.toContain(h.jokerCard);
        } else expect(h.jokerCard).toBeNull();
        const pick = seeded(game + 99); let steps = 0;
        while (!h.isOver && steps++ < 400) {
          if (h.pendingSideShow) { h.answerSideShow(h.pendingSideShow.to, pick(2) === 0); continue; }
          const p = h.currentPlayer()!;
          if (!p.seen && pick(3) === 0) h.see(p.id);
          const l = h.legalActions(p.id)!; const r = pick(20);
          const type = r === 0 ? 'pack' : r === 1 && l.show ? 'show' : r < 4 && l.sideshow ? 'sideshow' : r < 9 && l.raise ? 'raise' : 'chaal';
          h.act(p.id, { type } as any);
        }
        expect(h.isOver).toBe(true);
        expect(Object.values(h.result!.net).reduce((a, b) => a + b, 0)).toBe(0);
        // Winners at a show hold the best hand in this mode.
        if (h.result!.reason !== 'fold') {
          const shown = Object.keys(h.result!.revealed);
          const best = Math.max(...shown.map((id) => h.value(h.player(id)!.cards).score));
          for (const w of h.result!.winners) expect(h.value(h.player(w)!.cards).score).toBe(best);
        }
        // Mode and joker survive a save and restore.
        const r2 = TeenPattiHand.fromState(h.toState());
        expect(r2.variant).toBe(variant); expect(r2.jokerCard).toBe(h.jokerCard);
      }
    }
  });
});
