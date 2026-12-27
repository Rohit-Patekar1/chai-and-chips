import { describe, it, expect } from 'vitest';
import { evaluate5, newDeck, evaluateTeenPatti } from '../src';

describe('exhaustive frequency checks', () => {
  it('all 2,598,960 five-card hands fall into the known category counts', () => {
    const d = newDeck(); const counts = new Array(9).fill(0);
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++)
      for (let e = c + 1; e < 52; e++) for (let f = e + 1; f < 52; f++)
        counts[evaluate5([d[a], d[b], d[c], d[e], d[f]]).category]++;
    expect(counts).toEqual([1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
  }, 120000);
  it('all 22,100 three-card hands fall into the known Teen Patti counts', () => {
    const d = newDeck(); const counts = new Array(6).fill(0);
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++)
      counts[evaluateTeenPatti([d[a], d[b], d[c]]).category]++;
    // high card, pair, color, sequence, pure sequence, trail
    expect(counts).toEqual([16440, 3744, 1096, 720, 48, 52]);
  });
});
