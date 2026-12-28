import { ls } from './storage';
/**
 * Small synthesized sounds, no audio files: a card swish is a burst of filtered noise,
 * a chip is a short noise click over a bright ring, a check is two soft knocks.
 */
let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let muted = ls.getItem('cc.muted') === '1';
export const isMuted = () => muted;
export function setMuted(m: boolean) { muted = m; ls.setItem('cc.muted', m ? '1' : '0'); }

function ac(): AudioContext | null {
  if (muted) return null;
  try {
    ctx = ctx || new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    if (!noise) {
      noise = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return ctx;
  } catch { return null; }
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.08, delay = 0, slideTo?: number) {
  const c = ac(); if (!c) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}

/** Filtered noise: a swish (band-pass sweep) or a click (short high-pass). */
function hiss(dur: number, gain: number, delay: number, from: number, to: number, q = 1.2, type: BiquadFilterType = 'bandpass') {
  const c = ac(); if (!c || !noise) return;
  const t = c.currentTime + delay;
  const src = c.createBufferSource(); src.buffer = noise;
  const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.3); src.stop(t + dur + 0.02);
}

function chipClack(delay = 0, gain = 1) {
  hiss(0.035, 0.16 * gain, delay, 5200, 3800, 2.5);
  tone(3100 + Math.random() * 500, 0.05, 'sine', 0.035 * gain, delay);
  tone(1900 + Math.random() * 300, 0.07, 'triangle', 0.02 * gain, delay + 0.005);
}

export const sfx = {
  turn: () => { tone(660, 0.12, 'triangle', 0.08); tone(880, 0.2, 'triangle', 0.07, 0.11); },
  /** One card dealt or flipped. */
  card: (delay = 0) => hiss(0.09, 0.22, delay, 2400, 900, 0.9),
  /** A whole deal: one swish per card, timed with the deal animation. */
  deal: (cards: number) => { for (let i = 0; i < Math.min(cards, 18); i++) sfx.card(i * 0.07); },
  /** Chips into the pot; more chips, more clicks. */
  chip: (n = 2) => { for (let i = 0; i < n; i++) chipClack(i * 0.045 + Math.random() * 0.01, 1 - i * 0.12); },
  check: () => { hiss(0.04, 0.12, 0, 600, 300, 1.5, 'lowpass'); hiss(0.04, 0.1, 0.11, 600, 300, 1.5, 'lowpass'); },
  fold: () => { hiss(0.14, 0.12, 0, 1400, 500, 0.7); tone(200, 0.12, 'sine', 0.03, 0.02, 150); },
  /** The pot sliding over to the winner. */
  pot: () => { for (let i = 0; i < 7; i++) chipClack(i * 0.035, 0.8); },
  win: () => { sfx.pot(); [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.24, 'triangle', 0.06, 0.25 + i * 0.09)); },
  pop: () => { tone(520, 0.08, 'sine', 0.06, 0, 900); },
  tick: () => tone(1200, 0.03, 'square', 0.025),
};

/** The sound for a player's move, by what the table reports they did. */
export function actionSound(type: string, amount?: number) {
  if (['fold', 'pack'].includes(type)) return sfx.fold();
  if (['check', 'deny'].includes(type)) return sfx.check();
  if (type === 'see') return sfx.card();
  if (amount) return sfx.chip(amount > 0 ? Math.min(5, 2 + Math.floor(Math.log10(Math.max(1, amount)))) : 2);
}
