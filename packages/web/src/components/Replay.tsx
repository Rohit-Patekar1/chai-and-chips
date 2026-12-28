import React, { useEffect, useMemo, useState } from 'react';
import { buildReplay } from '../replay';
import { Card } from './Card';
import { Icon } from './ui';
import { fmt } from '../format';

/** Step through one saved hand, action by action. */
export function Replay({ hand, onClose }: { hand: any; onClose: () => void }) {
  const steps = useMemo(() => buildReplay(hand.summary), [hand]);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    if (!playing) return;
    if (i >= steps.length - 1) { setPlaying(false); return; }
    const t = setTimeout(() => setI((x) => Math.min(steps.length - 1, x + 1)), i === 0 ? 1100 : 1300);
    return () => clearTimeout(t);
  }, [playing, i, steps.length]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { setPlaying(false); setI((x) => Math.min(steps.length - 1, x + 1)); }
      if (e.key === 'ArrowLeft') { setPlaying(false); setI((x) => Math.max(0, x - 1)); }
      if (e.key === 'Escape') onClose();
      if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [steps.length, onClose]);
  const s = steps[i];
  const isHoldem = hand.game === 'holdem';
  const mode = hand.summary.variant && hand.summary.variant !== 'classic' ? ` · ${({ muflis: 'Muflis', ak47: 'AK47', joker: 'Joker' } as any)[hand.summary.variant]}` : '';
  const go = (n: number) => { setPlaying(false); setI(Math.max(0, Math.min(steps.length - 1, n))); };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal replay" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Hand replay">
        <div className="replay-head">
          <div><b>{hand.table}</b><span className="muted"> · hand #{hand.summary.handNo}{mode}</span></div>
          <button className="icon-btn" onClick={onClose} title="Close"><Icon name="close" /></button>
        </div>
        <div className="replay-felt">
          {isHoldem && (
            <div className="replay-board">
              {Array.from({ length: 5 }, (_, k) => s.board[k] ? <Card key={`${k}${s.board[k]}`} card={s.board[k]} size="sm" glow={false} /> : <div key={k} className="card-slot sm" />)}
            </div>
          )}
          {!isHoldem && hand.summary.joker && <div className="replay-joker"><Card card={hand.summary.joker} size="xs" glow={false} /> Joker</div>}
          <div className="replay-pot"><span className="coin" />{fmt(s.pot)}</div>
        </div>
        <div className="replay-step" key={i}>{s.label}</div>
        <div className="replay-players">
          {s.players.map((p) => (
            <div key={p.seat} className={`rp ${p.folded ? 'folded' : ''} ${s.actorSeat === p.seat ? 'acting' : ''} ${s.final && p.won ? 'won' : ''} ${p.you ? 'you' : ''}`}>
              <span className="rp-name">{p.name}{!isHoldem && !s.final && !p.folded && <small>{p.seen ? 'seen' : 'blind'}</small>}{p.allIn && !s.final && <small>all-in</small>}</span>
              <span className="rp-cards">
                {(p.cards ?? Array(isHoldem ? 2 : 3).fill(null)).map((c, k) => <Card key={k} card={c} size="xs" glow={false} dim={p.folded && !s.final} />)}
              </span>
              <span className="rp-side">
                {s.final
                  ? <b className={p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}>{p.net > 0 ? '+' : ''}{fmt(p.net)}</b>
                  : p.committed > 0 && <span className="rp-bet"><span className="coin" />{fmt(p.committed)}</span>}
                {p.stack !== null && <small>{fmt(p.stack)} left</small>}
                {s.final && p.handName && <small>{p.handName}</small>}
              </span>
            </div>
          ))}
        </div>
        <input className="replay-scrub" type="range" min={0} max={steps.length - 1} value={i} onChange={(e) => go(Number(e.target.value))} aria-label="Step" />
        <div className="replay-controls">
          <button className="icon-btn" onClick={() => go(0)} title="Start" disabled={i === 0}><Icon name="first" /></button>
          <button className="icon-btn" onClick={() => go(i - 1)} title="Back one step" disabled={i === 0}><Icon name="back" /></button>
          <button className="btn small gold" onClick={() => { if (i >= steps.length - 1) { setI(0); setPlaying(true); } else setPlaying(!playing); }}>
            {playing ? 'Pause' : i >= steps.length - 1 ? 'Play again' : 'Play'}
          </button>
          <button className="icon-btn" onClick={() => go(i + 1)} title="Next step" disabled={i >= steps.length - 1}><Icon name="next" /></button>
          <button className="icon-btn" onClick={() => go(steps.length - 1)} title="End" disabled={i >= steps.length - 1}><Icon name="last" /></button>
          <span className="muted small">{i + 1} / {steps.length}</span>
        </div>
      </div>
    </div>
  );
}
