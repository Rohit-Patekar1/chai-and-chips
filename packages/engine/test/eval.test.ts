import { describe, it, expect } from 'vitest';
import { evaluate5, evaluateBest, evaluateTeenPatti, newDeck, shuffle, assertCards } from '../src';

const h = (s: string) => s.split(' ');
const p5 = (s: string) => evaluate5(h(s));
const tp = (s: string) => evaluateTeenPatti(h(s));

describe('poker 5-card ranking', () => {
  it('names every category', () => {
    expect(p5('As Ks Qs Js Ts').name).toBe('Straight Flush');
    expect(p5('9c 9d 9h 9s 2c').name).toBe('Four of a Kind');
    expect(p5('9c 9d 9h 2s 2c').name).toBe('Full House');
    expect(p5('Ah 9h 7h 4h 2h').name).toBe('Flush');
    expect(p5('9c 8d 7h 6s 5c').name).toBe('Straight');
    expect(p5('Ac 2d 3h 4s 5c').name).toBe('Straight');
    expect(p5('9c 9d 9h 3s 2c').name).toBe('Three of a Kind');
    expect(p5('9c 9d 4h 4s 2c').name).toBe('Two Pair');
    expect(p5('9c 9d 7h 4s 2c').name).toBe('Pair');
    expect(p5('Kc 9d 7h 4s 2c').name).toBe('High Card');
  });
  it('orders categories correctly', () => {
    const order = ['Kc 9d 7h 4s 2c', '9c 9d 7h 4s 2c', '9c 9d 4h 4s 2c', '9c 9d 9h 3s 2c', '9c 8d 7h 6s 5c',
      'Ah 9h 7h 4h 2h', '9c 9d 9h 2s 2c', '9c 9d 9h 9s 2c', '9s 8s 7s 6s 5s'];
    for (let i = 1; i < order.length; i++) expect(p5(order[i]).score).toBeGreaterThan(p5(order[i - 1]).score);
  });
  it('wheel is the lowest straight and steel wheel the lowest straight flush', () => {
    expect(p5('Ac 2d 3h 4s 5c').score).toBeLessThan(p5('2c 3d 4h 5s 6c').score);
    expect(p5('As 2s 3s 4s 5s').score).toBeLessThan(p5('2h 3h 4h 5h 6h').score);
    expect(p5('As 2s 3s 4s 5s').name).toBe('Straight Flush');
    expect(p5('Qc Kd Ah 2s 3c').name).toBe('High Card'); // no wrap-around
  });
  it('kickers decide within a category', () => {
    expect(p5('9c 9d Ah 4s 2c').score).toBeGreaterThan(p5('9h 9s Kh Qs Jc').score);
    expect(p5('Kc Kd 2h 2s 3c').score).toBeGreaterThan(p5('Qc Qd Jh Js Ac').score);
    expect(p5('Kc Kd 2h 2s 4c').score).toBeGreaterThan(p5('Kh Ks 2d 2c 3c').score);
    expect(p5('3c 3d 3h 2s 2c').score).toBeGreaterThan(p5('2h 2s 2d Ac Ad').score);
    expect(p5('Ah 9h 7h 4h 3h').score).toBeGreaterThan(p5('Ad 9d 7d 4d 2d').score);
    expect(p5('Ah Kd 7h 4s 3c').score).toBe(p5('As Kh 7d 4c 3h').score);
  });
  it('picks the best five of seven', () => {
    const v = evaluateBest(h('Ah Kh 2c 3d Qh Jh Th'));
    expect(v.name).toBe('Straight Flush');
    expect(v.cards.sort()).toEqual(h('Ah Kh Qh Jh Th').sort());
    expect(evaluateBest(h('2c 2d 2h 3s 3c 3d 9h')).name).toBe('Full House');
    expect(evaluateBest(h('2c 2d 2h 3s 3c 3d 9h')).score).toBe(p5('3s 3c 3d 2c 2d').score);
    // board plays: both players share the same best hand
    const board = h('As Ks Qs Js Ts');
    expect(evaluateBest([...board, '2c', '3d']).score).toBe(evaluateBest([...board, '4h', '5h']).score);
  });
});

describe('teen patti ranking', () => {
  it('names every category', () => {
    expect(tp('Ac Ad Ah').name).toBe('Trail');
    expect(tp('Qs Js Ts').name).toBe('Pure Sequence');
    expect(tp('Qs Jd Ts').name).toBe('Sequence');
    expect(tp('Qs 8s 3s').name).toBe('Color');
    expect(tp('Qs Qd 3s').name).toBe('Pair');
    expect(tp('Qs 8d 3s').name).toBe('High Card');
  });
  it('orders categories: trail > pure seq > seq > color > pair > high', () => {
    const order = ['As Kd 9c', '2s 2d 3c', '2s 4s 5s', '2s 3d 4c', '2s 3s 4s', '2s 2d 2c'];
    for (let i = 1; i < order.length; i++) expect(tp(order[i]).score).toBeGreaterThan(tp(order[i - 1]).score);
  });
  it('A-K-Q is the top sequence, A-2-3 second, then K-Q-J', () => {
    expect(tp('As Kd Qc').score).toBeGreaterThan(tp('As 2d 3c').score);
    expect(tp('As 2d 3c').score).toBeGreaterThan(tp('Ks Qd Jc').score);
    expect(tp('Ks Qd Jc').score).toBeGreaterThan(tp('4s 3d 2c').score);
    expect(tp('As 2s 3s').score).toBeGreaterThan(tp('Ks Qs Js').score);
    expect(tp('As Ks Qs').score).toBeGreaterThan(tp('As 2s 3s').score);
    expect(tp('Ks As 2s').name).toBe('Color'); // K-A-2 is not a sequence
  });
  it('higher trail wins, A trail is the best hand', () => {
    expect(tp('Ac Ad Ah').score).toBeGreaterThan(tp('Kc Kd Kh').score);
    expect(tp('3c 3d 3h').score).toBeGreaterThan(tp('2c 2d 2h').score);
    expect(tp('2c 2d 2h').score).toBeGreaterThan(tp('As Ks Qs').score);
  });
  it('pair compares the pair first, then the kicker', () => {
    expect(tp('Ks Kd 2c').score).toBeGreaterThan(tp('Qs Qd Ac').score);
    expect(tp('Ks Kd 5c').score).toBeGreaterThan(tp('Kh Kc 4c').score);
    expect(tp('Ks Kd 5c').score).toBe(tp('Kh Kc 5h').score);
  });
  it('color and high card compare card by card', () => {
    expect(tp('Ks 9s 2s').score).toBeGreaterThan(tp('Kh 8h 7h').score);
    expect(tp('As 5d 3c').score).toBeGreaterThan(tp('Ks Qd 9c').score);
    expect(tp('As 5d 3c').score).toBe(tp('Ah 5c 3d').score);
  });
});

describe('deck and shuffle', () => {
  it('has 52 unique cards and shuffles to a permutation', () => {
    const d = newDeck();
    expect(d.length).toBe(52);
    assertCards(d);
    const s = shuffle(d);
    expect(s.slice().sort()).toEqual(d.slice().sort());
  });
  it('shuffle is roughly uniform', () => {
    const counts = new Array(52).fill(0);
    for (let i = 0; i < 20000; i++) counts[shuffle(newDeck()).indexOf('As')]++;
    for (const c of counts) expect(Math.abs(c - 20000 / 52)).toBeLessThan(120);
  });
});
