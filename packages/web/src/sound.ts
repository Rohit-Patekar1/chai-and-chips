import { ls } from './storage';
/** Small synthesized sounds, no audio files. */
let ctx: AudioContext | null = null;
let muted = ls.getItem('cc.muted') === '1';
export const isMuted = () => muted;
export function setMuted(m: boolean) { muted = m; ls.setItem('cc.muted', m ? '1' : '0'); }

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.08, delay = 0) {
  if (muted) return;
  try {
    ctx = ctx || new (window.AudioContext || (window as any).webkitAudioContext)();
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
  } catch { /* audio not available */ }
}
export const sfx = {
  turn: () => { tone(660, 0.12, 'triangle', 0.09); tone(880, 0.18, 'triangle', 0.08, 0.12); },
  chip: () => { tone(2200, 0.04, 'square', 0.03); tone(1700, 0.05, 'square', 0.025, 0.04); },
  card: () => tone(320, 0.05, 'sawtooth', 0.025),
  fold: () => tone(180, 0.12, 'sine', 0.05),
  win: () => { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.07, i * 0.09)); },
  tick: () => tone(1200, 0.03, 'square', 0.03),
};
