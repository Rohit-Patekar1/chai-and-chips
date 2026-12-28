import React from 'react';

const SUIT: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK: Record<string, string> = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };

interface Props { card?: string | null; size?: 'xs' | 'sm' | 'md' | 'lg'; dim?: boolean; glow?: boolean; delay?: number; style?: React.CSSProperties; wild?: boolean }

/** A playing card. With no card it shows the back. Faces flip in when they first appear. */
export function Card({ card, size = 'md', dim, glow, delay = 0, style, wild }: Props) {
  const face = !!card;
  const rank = card ? (RANK[card[0]] ?? card[0]) : '';
  const suit = card ? SUIT[card[1]] : '';
  const red = card ? card[1] === 'h' || card[1] === 'd' : false;
  return (
    <div className={`card card-${size} ${dim ? 'card-dim' : ''} ${glow ? 'card-glow' : ''} ${wild && card ? 'card-wild' : ''}`} style={{ animationDelay: `${delay}ms`, ...style }}>
      <div className={`card-inner ${face ? 'is-face' : ''}`} style={{ transitionDelay: `${delay}ms` }}>
        <div className="card-back" />
        <div className={`card-face ${red ? 'red' : 'black'}`}>
          <span className="card-corner">{rank}<i>{suit}</i></span>
          <span className="card-pip">{suit}</span>
          <span className="card-corner br">{rank}<i>{suit}</i></span>
        </div>
      </div>
    </div>
  );
}
