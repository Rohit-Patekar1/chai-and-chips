import React from 'react';
import { short } from '../format';

const COLORS = ['#f2b84b', '#e2574c', '#3a86ff', '#2bb673', '#9b5de5', '#111827'];

/** A small stack of chips with an amount label. */
export function ChipStack({ amount, label = true, className = '' }: { amount: number; label?: boolean; className?: string }) {
  if (!amount) return null;
  const n = Math.min(5, 1 + Math.floor(Math.log10(Math.max(1, amount))));
  return (
    <div className={`chipstack ${className}`}>
      <div className="chips">
        {Array.from({ length: n }, (_, i) => <span key={i} className="chip" style={{ background: COLORS[(i + Math.floor(amount / 7)) % COLORS.length], bottom: i * 3 }} />)}
      </div>
      {label && <span className="chip-amount">{short(amount)}</span>}
    </div>
  );
}
