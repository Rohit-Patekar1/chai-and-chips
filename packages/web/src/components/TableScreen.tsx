import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TableView, SeatView, User } from '../types';
import type { Transport, OnlineTransport } from '../transport';
import { TableCall } from '../rtc';
import { InvitePicker } from './Friends';
import { Card } from './Card';
import { Avatar, PeerAudio } from './Avatar';
import { ChipStack } from './Chips';
import { fmt, short, ACTION_LABEL, GAME_NAME } from '../format';
import { sfx, isMuted, setMuted, actionSound } from '../sound';
import { Modal, useToasts, Icon } from './ui';
import { evaluateBest, evaluateTeenPattiVariant, wildRanks, rankOf, TEEN_PATTI_VARIANT_NAMES } from '@cc/engine';

interface Props { transport: Transport; user: User; tableId: string; wallet: number | null; onExit: () => void }

function useNow(active: boolean, every = 100) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!active) return; const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t); }, [active, every]);
  return now;
}

function useLandscape() {
  const q = '(min-aspect-ratio: 1/1)';
  const [l, setL] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const f = () => setL(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return l;
}

/** Seat positions around the oval, with your seat always at the bottom. */
function seatPositions(n: number, mySeat: number | null, landscape: boolean) {
  const rx = landscape ? 45 : 40; const ry = landscape ? 41 : 41;
  return Array.from({ length: n }, (_, seat) => {
    const d = (seat - (mySeat ?? 0) + n) % n;
    const a = Math.PI / 2 + (d * 2 * Math.PI) / n;
    const x = 50 + rx * Math.cos(a); const y = 50 + ry * Math.sin(a);
    return {
      x, y,
      bx: 50 + rx * (landscape ? 0.6 : 0.4) * Math.cos(a), by: 50 + ry * (landscape ? 0.56 : 0.5) * Math.sin(a),
      // seats in the top half show their cards below the plate, toward the middle of the table
      top: y < 40,
      side: (y < 40 ? 'top' : x < 38 ? 'left' : x > 62 ? 'right' : 'bottom') as 'top' | 'left' | 'right' | 'bottom',
      dx: 50 - x, dy: 50 - y,
    };
  });
}

const RANK_NAMES: Record<string, string> = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: 'Ten', '9': 'Nine', '8': 'Eight', '7': 'Seven', '6': 'Six', '5': 'Five', '4': 'Four', '3': 'Three', '2': 'Two' };
const rankName = (c: string) => RANK_NAMES[c[0]] ?? c[0];
const REACTIONS = ['👏', '😂', '😮', '😎', '🔥', '🙏', '😡', '☕'];

export function TableScreen({ transport, user, tableId, wallet, onExit }: Props) {
  const [view, setView] = useState<TableView | null>(null);
  const [offset, setOffset] = useState(0);
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [buyIn, setBuyIn] = useState<{ seat: number; amount: number } | null>(null);
  const [topUp, setTopUp] = useState<number | null>(null);
  const [raise, setRaise] = useState(0);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [muted, setMutedState] = useState(isMuted());
  const [, force] = useState(0);
  const { toasts, toast } = useToasts();
  const landscape = useLandscape();
  const compact = !landscape && window.innerHeight < 760;
  const [inviting, setInviting] = useState(false);
  const callRef = useRef<TableCall | null>(null);
  const lastTurn = useRef('');
  const lastHand = useRef(0);
  const lastBoard = useRef(0);
  const heard = useRef(new Set<string>());
  const [reactions, setReactions] = useState<{ id: number; seat: number | null; emoji: string; name: string }[]>([]);
  const [reactOpen, setReactOpen] = useState(false);
  const lastChat = useRef(0);
  const online = transport.kind === 'online';

  // Subscribe to this table's state.
  useEffect(() => {
    const off = transport.on('table:state', (v: TableView) => {
      if (v.id !== tableId) return;
      setOffset(v.serverNow - Date.now());
      setView(v);
    });
    const watch = () => transport.emit('table:watch', { tableId }).catch((e) => toast(e.message, 'error'));
    const off2 = transport.on('reconnected', watch);
    let rid = 0;
    const off3 = transport.on('table:reaction', (r: { seat: number | null; emoji: string; name: string }) => {
      const id = ++rid + Date.now();
      setReactions((list) => [...list.slice(-11), { id, ...r }]);
      sfx.pop();
      setTimeout(() => setReactions((list) => list.filter((x) => x.id !== id)), 2600);
    });
    watch();
    return () => { off(); off2(); off3(); transport.emit('table:unwatch').catch(() => undefined); callRef.current?.leave(); };
  }, [transport, tableId, toast]);

  const me = view && view.you.seat !== null ? view.seats[view.you.seat] : null;
  const myTurn = !!view && (!!view.you.holdem || !!view.you.teenpatti);

  // Sounds and small reactions to new state.
  useEffect(() => {
    if (!view) return;
    const key = myTurn ? `${view.handNo}:${view.hand?.deadline}` : '';
    if (myTurn && key !== lastTurn.current) { sfx.turn(); if (navigator.vibrate) navigator.vibrate(60); }
    lastTurn.current = key;
    if (view.handNo !== lastHand.current && view.phase === 'playing') {
      const dealt = view.seats.filter((s) => s?.inHand).length * (view.game === 'holdem' ? 2 : 3);
      sfx.deal(dealt); lastHand.current = view.handNo; lastBoard.current = 0;
    }
    // Everyone's moves make their sound once.
    for (const s of view.seats) {
      const a = s?.lastAction; if (!s || !a) continue;
      const k = `${view.handNo}:${s.seat}:${a.at}`;
      if (heard.current.has(k)) continue;
      heard.current.add(k);
      if (Date.now() + offset - a.at < 3000) actionSound(a.type, a.amount);
    }
    if (heard.current.size > 400) heard.current = new Set([...heard.current].slice(-100));
    const board = view.hand?.board.length ?? 0;
    if (board > lastBoard.current) { for (let i = 0; i < board - lastBoard.current; i++) sfx.card(i * 0.09); lastBoard.current = board; }
    if (view.result && lastHand.current !== -view.handNo) {
      if (view.result.winners.some((w) => w.seat === view.you.seat)) sfx.win(); else sfx.pot();
      lastHand.current = -view.handNo;
    }
    const msgs = view.chat.filter((m) => !m.system).length;
    if (msgs > lastChat.current && !chatOpen && lastChat.current) setUnread((u) => u + msgs - lastChat.current);
    lastChat.current = msgs;
  }, [view, myTurn, chatOpen]);

  useEffect(() => { setRaiseOpen(false); }, [view?.handNo, view?.hand?.deadline]);

  // Default raise size when it becomes your turn.
  useEffect(() => {
    const l = view?.you.holdem;
    if (l?.raise) setRaise((r) => (r >= l.minRaiseTo && r <= l.maxRaiseTo ? r : l.minRaiseTo));
  }, [view?.you.holdem?.minRaiseTo, view?.you.holdem?.maxRaiseTo]);

  const ticking = !!view?.hand?.deadline;
  const now = useNow(ticking) + offset;

  const act = useCallback(async (ev: string, payload: Record<string, unknown> = {}, sound?: () => void) => {
    if (busy) return;
    setBusy(true);
    try { await transport.emit(ev, { tableId, ...payload }); sound?.(); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }, [busy, transport, tableId, toast]);

  // --- voice and video ---
  const call = callRef.current;
  const ensureCall = () => {
    if (!online) { toast('Voice and video work in online games', 'info'); return null; }
    if (!callRef.current) callRef.current = new TableCall(transport as OnlineTransport, tableId, () => force((x) => x + 1));
    return callRef.current;
  };
  const toggleMic = async () => {
    const c = ensureCall(); if (!c) return;
    try {
      if (!c.joined) await c.join({ mic: true, cam: false });
      else if (c.mic) c.disableMic(); else await c.enableMic();
    } catch (e: any) { toast(e.message, 'error'); }
    if (c.error) toast(c.error, 'error');
    force((x) => x + 1);
  };
  const toggleCam = async () => {
    const c = ensureCall(); if (!c) return;
    try {
      if (!c.joined) await c.join({ mic: false, cam: true });
      else if (c.cam) c.disableCam(); else await c.enableCam();
    } catch (e: any) { toast(e.message, 'error'); }
    if (c.error) toast(c.error, 'error');
    force((x) => x + 1);
  };
  const leaveCall = () => { callRef.current?.leave(); force((x) => x + 1); };

  const positions = useMemo(() => seatPositions(view?.settings.maxSeats ?? 6, view?.you.seat ?? null, landscape), [view?.settings.maxSeats, view?.you.seat, landscape]);

  if (!view) return <div className="table-screen loading"><div className="spinner" /><p>Opening the table…</p></div>;

  const isHoldem = view.game === 'holdem';
  const hand = view.hand;
  const winners = new Set(view.result?.winners.map((w) => w.seat) ?? []);
  const stakes = isHoldem ? `Blinds ${fmt(view.settings.smallBlind)}/${fmt(view.settings.bigBlind)}` : `Boot ${fmt(view.settings.boot)} · Pot limit ${short(view.settings.potLimit!)}`;
  const seatedAnywhere = view.you.seat !== null;
  const variant = view.settings.variant ?? 'classic';
  const wild = isHoldem ? [] : wildRanks({ variant, jokerCard: hand?.joker ?? null });

  const openSeat = (seat: number) => {
    if (seatedAnywhere) return;
    const max = Math.min(view.settings.maxBuyIn, wallet ?? view.settings.maxBuyIn);
    if (wallet !== null && wallet < view.settings.minBuyIn) { toast(`You need ${fmt(view.settings.minBuyIn)} chips to sit here`, 'error'); return; }
    const preferred = isHoldem ? view.settings.bigBlind! * 100 : view.settings.minBuyIn * 2;
    setBuyIn({ seat, amount: Math.max(view.settings.minBuyIn, Math.min(max, preferred)) });
  };

  const peerOf = (s: SeatView) => (s.userId && call ? call.peers.get(s.userId) : undefined);

  const renderSeat = (s: SeatView | null, i: number) => {
    const p = positions[i];
    const vars = { left: `${p.x}%`, top: `${p.y}%`, '--dx': p.dx, '--dy': p.dy } as React.CSSProperties;
    if (!s) {
      if (seatedAnywhere) return <div key={`e${i}`} className="seat ghost" style={vars} aria-hidden />;
      return (
        <button key={`e${i}`} className="seat empty" style={vars} onClick={() => openSeat(i)}>
          <Icon name="plus" /><span>Sit here</span>
        </button>
      );
    }
    const isMe = i === view.you.seat;
    const peer = peerOf(s);
    const video = isMe ? (call?.cam ? call.local : null) : peer?.cam && call?.wantVideo && !peer.failed ? peer.stream : null;
    const left = s.isTurn && hand?.deadline ? Math.max(0, hand.deadline - now) : null;
    const ring = left !== null ? left / (hand!.turnMs || 1) : null;
    const showCards = !isMe && ((s.inHand && !s.folded) || s.cards);
    const last = s.lastAction;
    let status = '';
    if (s.allIn) status = 'All-in';
    else if (s.sittingOut) status = 'Sitting out';
    else if (!s.connected) status = 'Away';
    else if (s.leaving) status = 'Leaving';
    else if (!isHoldem && s.inHand && !s.folded) status = s.seen ? 'Seen' : 'Blind';
    else if (s.folded && hand) status = isHoldem ? 'Folded' : 'Packed';
    const cards = showCards && (
      <div className={`seat-cards n${s.cards?.length ?? s.cardCount} ${s.cards ? 'shown' : ''}`} key={`c${view.handNo}`}>
        {(s.cards ?? Array(s.cardCount).fill(null)).map((c, k) => (
          <Card key={k} card={c} size={s.cards ? 'sm' : 'xs'} dim={s.folded} delay={k * 70 + i * 40} style={{ '--k': k } as React.CSSProperties} />
        ))}
      </div>
    );
    return (
      <div key={`s${i}`} style={vars}
        className={`seat pos-${p.side} ${s.isTurn ? 'turn' : ''} ${s.folded ? 'folded' : ''} ${winners.has(i) ? 'winner' : ''} ${isMe ? 'me' : ''} ${video ? 'with-video' : ''}`}>
        {last && view.phase === 'playing' && Date.now() + offset - last.at < 4500 && (
          <div className={`bubble a-${last.type}`} key={last.at}>{ACTION_LABEL[last.type] ?? last.type}{last.amount ? ` ${short(last.amount)}` : ''}</div>
        )}
        {!p.top && cards}
        <div className="pod">
          <div className="seat-avatar">
            <Avatar avatar={s.avatar} size={landscape ? 60 : compact ? 36 : 44} video={video} mirrored={isMe} ring={ring} urgent={ring !== null && ring < 0.3} />
            {left !== null && <span className={`timer ${ring! < 0.3 ? 'urgent' : ''}`}>{Math.ceil(left / 1000)}</span>}
            {s.isDealer && <span className="dealer" title="Dealer">D</span>}
            {isHoldem && (s.isSB || s.isBB) && <span className="blind-chip">{s.isSB ? 'SB' : 'BB'}</span>}
            {peer && (
              <button className={`peer-mic ${peer.mic ? 'on' : ''} ${peer.mutedByMe ? 'muted' : ''}`} title={peer.mutedByMe ? `Unmute ${s.name}` : `Mute ${s.name}`}
                onClick={() => call!.setPeerMuted(peer.userId, !peer.mutedByMe)}>
                <Icon name={peer.mutedByMe || !peer.mic ? 'micoff' : 'mic'} />
              </button>
            )}
            {isMe && call?.joined && <span className={`peer-mic self ${call.mic ? 'on' : ''}`}><Icon name={call.mic ? 'mic' : 'micoff'} /></span>}
            {peer?.failed && (
              <button className="peer-warn" title={`Voice and video couldn't connect with ${s.name}`}
                onClick={() => toast(call?.relayAvailable
                  ? `Voice and video couldn't connect with ${s.name}. Ask them to check their connection and rejoin the call.`
                  : `Voice and video couldn't connect with ${s.name}. Some mobile networks block direct calls; switching to Wi-Fi usually fixes it.`, 'info')}>
                <Icon name="warn" />
              </button>
            )}
          </div>
          <div className="plate">
            <div className="plate-name">{s.isBot && <span className="bot-tag">BOT</span>}{isMe ? 'You' : s.name.replace(' (bot)', '')}</div>
            <div className="plate-stack"><span className="coin" />{fmt(s.stack)}</div>
            {status && <div className={`plate-status st-${status.toLowerCase().replace(/[^a-z]/g, '')}`}>{status}</div>}
          </div>
        </div>
        {p.top && cards}
        {s.handName && <div className="hand-name">{s.handName}</div>}
        {!isHoldem && s.inHand && s.total > 0 && !view.result && <div className="in-pot"><span className="coin" />{short(s.total)}</div>}
        {peer && <PeerAudio stream={peer.stream} muted={peer.mutedByMe} />}
      </div>
    );
  };

  // ----- action dock -----
  const hl = view.you.holdem; const tl = view.you.teenpatti;
  const potForSizing = hand ? hand.pot + view.seats.reduce((x, s) => x + (s?.bet ?? 0), 0) : 0;
  const myCards = me?.cards ?? null;
  let myHandLabel = '';
  try {
    if (myCards && me?.inHand && !me.folded) {
      if (!isHoldem && myCards.length === 3) {
        const v = evaluateTeenPattiVariant(myCards, { variant: view.settings.variant ?? 'classic', jokerCard: hand?.joker ?? null });
        myHandLabel = view.settings.variant === 'muflis' ? `${v.name} (low wins)` : v.name;
      }
      else if (isHoldem && hand && hand.board.length >= 3) myHandLabel = evaluateBest([...myCards, ...hand.board]).name;
      else if (isHoldem && myCards.length === 2) myHandLabel = myCards[0][0] === myCards[1][0] ? 'Pocket pair' : myCards[0][1] === myCards[1][1] ? 'Suited' : '';
    }
  } catch { myHandLabel = ''; }

  const holdemPreset = (f: number) => {
    if (!hl) return;
    const callAmt = hl.callAmount;
    const target = (hand?.currentBet ?? 0) + Math.round((potForSizing + callAmt) * f);
    setRaise(Math.max(hl.minRaiseTo, Math.min(hl.maxRaiseTo, target)));
  };

  return (
    <div className={`table-screen game-${view.game} ${compact ? 'compact' : ''} ${landscape ? '' : 'portrait'}`}>
      <header className="table-top">
        <button className="icon-btn" onClick={onExit} title="Back to lobby"><Icon name="back" /></button>
        <div className="table-title">
          <b>{view.name}</b>
          <span>{GAME_NAME[view.game]} · {stakes}</span>
        </div>
        {online && (
          <button className="icon-btn invite-btn" title="Invite friends" onClick={() => setInviting(true)}><Icon name="user" /><span className="hide-sm">Invite</span></button>
        )}
        {view.code && (
          <button className="code-pill" title="Copy invite link" onClick={() => {
            const link = `${location.origin}${location.pathname}#/join/${view.code}`;
            navigator.clipboard?.writeText(link).then(() => toast('Invite link copied', 'ok'), () => toast(`Code: ${view.code}`, 'info'));
          }}><Icon name="link" /> {view.code}</button>
        )}
        <div className="top-actions">
          <button className={`icon-btn ${call?.mic ? 'active' : ''}`} onClick={toggleMic} title={call?.mic ? 'Mute your mic' : 'Turn on your mic'}><Icon name={call?.mic ? 'mic' : 'micoff'} /></button>
          <button className={`icon-btn ${call?.cam ? 'active' : ''}`} onClick={toggleCam} title={call?.cam ? 'Turn off camera' : 'Turn on camera'}><Icon name={call?.cam ? 'cam' : 'camoff'} /></button>
          {call?.joined && (
            <button className={`icon-btn ${call.wantVideo ? '' : 'saver'}`} onClick={() => {
              call.setWantVideo(!call.wantVideo);
              toast(call.wantVideo ? 'Showing everyone’s video' : 'Data saver on: you still hear everyone, but their video is off', 'info');
            }} title={call.wantVideo ? 'Data saver: stop receiving video' : 'Show everyone’s video'}><Icon name={call.wantVideo ? 'eye' : 'eyeoff'} /></button>
          )}
          {call?.joined && <button className="icon-btn danger" onClick={leaveCall} title="Leave voice and video"><Icon name="hangup" /></button>}
          <button className="icon-btn" onClick={() => { setMuted(!muted); setMutedState(!muted); }} title={muted ? 'Sounds on' : 'Sounds off'}><Icon name={muted ? 'soundoff' : 'sound'} /></button>
          <button className="icon-btn chat-btn" onClick={() => { setChatOpen(!chatOpen); setUnread(0); }} title="Chat"><Icon name="chat" />{unread > 0 && <i className="badge">{unread}</i>}</button>
        </div>
      </header>

      <div className="felt-wrap">
        <div className="felt-box"><div className={`felt ${landscape ? 'wide' : 'tall'}`}>
          <div className="felt-inner">
            <div className="felt-texture" />
            <div className="bet-line" />
            <div className="felt-logo"><b>{isHoldem ? "Texas Hold'em" : variant !== 'classic' ? `Teen Patti · ${TEEN_PATTI_VARIANT_NAMES[variant]}` : 'Teen Patti'}</b><span>{stakes}</span></div>
            <div className="center">
              {hand && isHoldem && (
                <div className="board">
                  {Array.from({ length: 5 }, (_, k) => hand.board[k]
                    ? <Card key={k} card={hand.board[k]} size="md" delay={(k < 3 ? k : 0) * 90} glow={false} />
                    : <div key={k} className="card-slot" />)}
                </div>
              )}
              {hand && (hand.pot > 0 || !isHoldem) && <div className="pot" key={`pot${view.handNo}`}><ChipStack amount={hand.pot || 0} label={false} className="big" /><span><small>Pot</small><b>{fmt(hand.pot)}</b></span></div>}
              {hand && !isHoldem && hand.joker && (
                <div className="joker-card" title={`Every ${rankName(hand.joker)} is wild this hand`}>
                  <Card card={hand.joker} size="sm" glow={false} /><span><small>Joker</small><b>{rankName(hand.joker)}s wild</b></span>
                </div>
              )}
              {hand && !isHoldem && <div className="stake">Stake {fmt(hand.stake)} · Chaal {fmt(hand.stake * 2)}{variant === 'muflis' ? ' · Lowest hand wins' : variant === 'ak47' ? ' · A, K, 4, 7 wild' : ''}</div>}
              {!hand && view.phase === 'waiting' && (
                <div className="waiting">{view.seats.filter(Boolean).length < 2 ? 'Waiting for players…' : 'Next hand is starting…'}</div>
              )}
              {view.result && (
                <div className="result">
                  {view.result.winners.map((w) => (
                    <div key={w.seat}><b>{w.seat === view.you.seat ? 'You' : w.name.replace(' (bot)', '')}</b> won <b className="gold">{fmt(w.amount)}</b>{w.handName ? <> with <b>{w.handName}</b></> : null}</div>
                  ))}
                </div>
              )}
              {hand?.pendingSideShow && <div className="sideshow-note">Side show: {view.seats[hand.pendingSideShow.fromSeat]?.name.replace(' (bot)', '')} ↔ {view.seats[hand.pendingSideShow.toSeat]?.name.replace(' (bot)', '')}</div>}
            </div>
            {isHoldem && view.seats.map((s, i) => (s && s.bet > 0 ? (
              <div key={`b${i}-${view.handNo}-${hand?.street}`} className="bet" style={{ left: `${positions[i].bx}%`, top: `${positions[i].by}%`, '--fx': positions[i].x - positions[i].bx, '--fy': positions[i].y - positions[i].by } as React.CSSProperties}><ChipStack amount={s.bet} /></div>
            ) : null))}
            {view.result && view.result.winners.map((w) => {
              const p = positions[w.seat];
              return p ? <div key={`win${view.handNo}-${w.seat}`} className="win-fly" style={{ '--tx': -p.dx, '--ty': -p.dy } as React.CSSProperties}><ChipStack amount={w.amount} label={false} /></div> : null;
            })}
            {view.seats.map(renderSeat)}
            {reactions.map((r, k) => {
              const p = r.seat !== null ? positions[r.seat] : null;
              return (
                <div key={r.id} className={`reaction ${p ? '' : 'from-rail'}`} style={p ? { left: `${p.x}%`, top: `${p.y}%` } : { left: `${50 + ((k % 5) - 2) * 8}%`, top: '86%' }}>
                  <span>{r.emoji}</span>{!p && <small>{r.name}</small>}
                </div>
              );
            })}
          </div>
        </div></div>
      </div>

      <div className="dock">
        {!seatedAnywhere && (
          <div className="dock-msg">
            <span>Pick an empty seat to join the game.</span>
            {wallet !== null && <span className="muted">Wallet <span className="coin" />{fmt(wallet)}</span>}
          </div>
        )}
        {seatedAnywhere && (
          <div className="dock-row">
            <div className={`my-cards ${me?.folded ? 'folded' : ''}`}>
              {me?.inHand && (myCards ?? Array(me.cardCount).fill(null)).map((c, k) => <Card key={`${view.handNo}-${k}-${c ?? 'b'}`} card={c} size="lg" delay={k * 80} wild={!!c && wild.includes(rankOf(c))} />)}
              {me?.inHand && view.you.canSee && (
                <button className="see-btn" onClick={() => act('tp:see', {})}><Icon name="eye" /> See cards</button>
              )}
              {(me?.handName || myHandLabel) && <div className="my-hand-name">{me?.handName ?? myHandLabel}</div>}
            </div>

            <div className="actions">
              {view.you.sittingOut && !me?.inHand && (
                <div className="action-msg">
                  <span>You are sitting out.</span>
                  {me && me.stack < view.settings.minStack && <button className="btn gold" onClick={() => setTopUp(Math.min(view.settings.maxBuyIn - me.stack, Math.max(view.settings.minBuyIn - me.stack, 1)))}>Top up</button>}
                  <button className="btn" onClick={() => act('table:sitout', { out: false })}>I’m back</button>
                </div>
              )}

              {hl && (
                <div className="holdem-actions">
                  {hl.raise && (landscape || raiseOpen) && (
                    <div className="raise-row">
                      {!landscape && <button className="raise-close" onClick={() => setRaiseOpen(false)} aria-label="Close raise"><Icon name="close" /></button>}
                      <div className="presets">
                        <button onClick={() => setRaise(hl.minRaiseTo)}>Min</button>
                        <button onClick={() => holdemPreset(0.5)}>½ Pot</button>
                        <button onClick={() => holdemPreset(0.75)}>¾ Pot</button>
                        <button onClick={() => holdemPreset(1)}>Pot</button>
                        <button onClick={() => setRaise(hl.maxRaiseTo)}>All-in</button>
                      </div>
                      <div className="raise-amount"><span className="coin" />{fmt(raise)}</div>
                      <input type="range" min={hl.minRaiseTo} max={hl.maxRaiseTo} step={Math.max(1, Math.floor((view.settings.bigBlind ?? 2) / 2))} value={raise}
                        onChange={(e) => setRaise(Number(e.target.value))} />
                    </div>
                  )}
                  <div className="btn-row">
                    <button className="btn act fold" disabled={busy} onClick={() => act('holdem:act', { type: 'fold' })}>Fold</button>
                    {hl.check
                      ? <button className="btn act check" disabled={busy} onClick={() => act('holdem:act', { type: 'check' })}>Check</button>
                      : <button className="btn act call" disabled={busy} onClick={() => act('holdem:act', { type: 'call' })}>Call {fmt(hl.callAmount)}</button>}
                    {hl.raise && (
                      <button className="btn act raise" disabled={busy} onClick={() => (!landscape && !raiseOpen) ? setRaiseOpen(true) : act('holdem:act', raise >= hl.maxRaiseTo ? { type: 'allin' } : { type: 'raise', amount: raise })}>
                        {!landscape && !raiseOpen ? ((hand?.currentBet ?? 0) === 0 ? 'Bet…' : 'Raise…') : raise >= hl.maxRaiseTo ? `All-in ${fmt(hl.maxRaiseTo)}` : `${(hand?.currentBet ?? 0) === 0 ? 'Bet' : 'Raise to'} ${fmt(raise)}`}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {tl && (
                <div className="btn-row tp-actions">
                  <button className="btn act fold" disabled={busy} onClick={() => act('tp:act', { type: 'pack' })}>Pack</button>
                  <button className="btn act call" disabled={busy} onClick={() => act('tp:act', { type: 'chaal' })}>{me?.seen ? 'Chaal' : 'Blind'} {fmt(tl.chaalAmount)}</button>
                  {tl.raise && <button className="btn act raise" disabled={busy} onClick={() => act('tp:act', { type: 'raise' })}>{me?.seen ? 'Raise' : 'Blind'} {fmt(tl.raiseAmount)}</button>}
                  {tl.show && <button className="btn act show" disabled={busy} onClick={() => act('tp:act', { type: 'show' })}>Show {fmt(tl.showAmount)}</button>}
                  {tl.sideshow && <button className="btn act side" disabled={busy} onClick={() => act('tp:act', { type: 'sideshow' })}>Side show {fmt(tl.sideshowAmount)}</button>}
                </div>
              )}

              {!myTurn && me?.inHand && !me.folded && hand?.toActSeat != null && (
                <div className="action-msg muted">
                  {hand.pendingSideShow ? 'Waiting for the side show answer…' : `Waiting for ${view.seats[hand.toActSeat]?.name.replace(' (bot)', '') ?? '…'}`}
                </div>
              )}
              {!myTurn && me?.folded && hand && <div className="action-msg muted">{isHoldem ? 'You folded.' : 'You packed.'} Next hand soon.</div>}
              {!hand && !view.you.sittingOut && seatedAnywhere && view.phase !== 'result' && <div className="action-msg muted">Waiting for the next hand…</div>}
            </div>

            <div className="me-menu">
              <div className="react-menu">
                <button className="icon-btn" title="Send a reaction" onClick={() => setReactOpen(!reactOpen)}><span className="emoji-ico">😊</span></button>
                {reactOpen && (
                  <div className="react-pop" onClick={() => setReactOpen(false)}>
                    {REACTIONS.map((e) => (
                      <button key={e} onClick={() => transport.emit('table:react', { tableId, emoji: e }).catch((x) => toast(x.message, 'info'))}>{e}</button>
                    ))}
                  </div>
                )}
              </div>
              <button className="icon-btn" title="Seat options" onClick={() => setMenuOpen(!menuOpen)}><Icon name="dots" /></button>
              {menuOpen && (
                <div className="menu-pop" onClick={() => setMenuOpen(false)}>
                  <button onClick={() => act('table:sitout', { out: !view.you.sittingOut })}>{view.you.sittingOut ? 'Sit back in' : 'Sit out next hand'}</button>
                  <button onClick={() => me && setTopUp(Math.max(1, Math.min(view.settings.maxBuyIn - me.stack - view.you.pendingTopUp, view.settings.minBuyIn)))} disabled={!me || me.stack + view.you.pendingTopUp >= view.settings.maxBuyIn}>Top up chips</button>
                  <button onClick={() => act('table:autotopup', { on: !view.you.autoTopUp })}>Auto top-up: {view.you.autoTopUp ? 'on' : 'off'}</button>
                  <button className="danger" onClick={async () => {
                    await act('table:leave');
                    if (!(me?.inHand && !me.folded)) toast('Your chips are back in your wallet', 'ok');
                    else toast('You’ll leave when this hand ends', 'info');
                  }}>Stand up</button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {inviting && <InvitePicker transport={transport} onClose={() => setInviting(false)} toast={toast} />}
      {chatOpen && (
        <Chat view={view} onClose={() => setChatOpen(false)} onSend={(text) => act('chat:send', { text })} />
      )}

      {view.you.sideShowAsk && hand?.deadline && (
        <Modal title="Side show?" onClose={() => undefined}>
          <p><b>{view.you.sideShowAsk.name.replace(' (bot)', '')}</b> wants to compare cards with you. The lower hand packs; on a tie, they pack.</p>
          <div className="countdown"><div style={{ width: `${Math.max(0, (hand.deadline - now) / hand.turnMs) * 100}%` }} /></div>
          <div className="btn-row">
            <button className="btn" onClick={() => act('tp:sideshow-answer', { accept: false })}>Deny</button>
            <button className="btn gold" onClick={() => act('tp:sideshow-answer', { accept: true })}>Accept</button>
          </div>
        </Modal>
      )}

      {buyIn && (
        <Modal title={`Buy in · ${GAME_NAME[view.game]}`} onClose={() => setBuyIn(null)}>
          <p className="muted">Take chips from your wallet to this seat. When you stand up, what’s left goes back.</p>
          <div className="big-amount"><span className="coin" />{fmt(buyIn.amount)}</div>
          <input type="range" min={view.settings.minBuyIn} max={Math.min(view.settings.maxBuyIn, wallet ?? view.settings.maxBuyIn)} step={isHoldem ? view.settings.bigBlind : view.settings.boot}
            value={buyIn.amount} onChange={(e) => setBuyIn({ ...buyIn, amount: Number(e.target.value) })} />
          <div className="range-labels"><span>{fmt(view.settings.minBuyIn)}</span><span>Wallet {fmt(wallet)}</span><span>{fmt(Math.min(view.settings.maxBuyIn, wallet ?? view.settings.maxBuyIn))}</span></div>
          {!isHoldem && <p className="hint">Teen Patti needs at least {fmt(view.settings.minStack)} so you can always cover your bets up to the pot limit.</p>}
          <div className="btn-row">
            <button className="btn" onClick={() => setBuyIn(null)}>Cancel</button>
            <button className="btn gold" onClick={async () => { const b = buyIn; setBuyIn(null); await act('table:sit', { seat: b.seat, buyIn: b.amount }, sfx.chip); }}>Sit down</button>
          </div>
        </Modal>
      )}

      {topUp !== null && me && (
        <Modal title="Top up" onClose={() => setTopUp(null)}>
          <div className="big-amount">+<span className="coin" />{fmt(topUp)}</div>
          <input type="range" min={1} max={Math.max(1, Math.min(view.settings.maxBuyIn - me.stack - view.you.pendingTopUp, wallet ?? 0))} value={topUp} onChange={(e) => setTopUp(Number(e.target.value))} />
          <p className="hint">{me.inHand ? 'Chips are added when this hand ends.' : 'Chips are added now.'}</p>
          <div className="btn-row">
            <button className="btn" onClick={() => setTopUp(null)}>Cancel</button>
            <button className="btn gold" onClick={async () => { const a = topUp; setTopUp(null); await act('table:topup', { amount: a }, sfx.chip); }}>Add chips</button>
          </div>
        </Modal>
      )}

      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </div>
  );
}

function Chat({ view, onClose, onSend }: { view: TableView; onClose: () => void; onSend: (t: string) => void }) {
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [view.chat.length]);
  return (
    <aside className="chat">
      <div className="chat-head"><b>Table chat</b><button className="icon-btn" onClick={onClose}><Icon name="close" /></button></div>
      <div className="chat-list" ref={list}>
        {view.chat.map((m, i) => m.system
          ? <div key={i} className="chat-sys">{m.text}</div>
          : <div key={i} className="chat-msg"><b>{m.name}</b> {m.text}</div>)}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onSend(text); setText(''); } }}>
        <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={view.you.seat === null ? 'Say hello…' : 'Message the table…'} />
        <button className="btn gold small" type="submit">Send</button>
      </form>
      <div className="quick">{['Nice hand!', 'GG 🙌', 'Chai break ☕', 'Bluff? 🤔'].map((q) => <button key={q} onClick={() => onSend(q)}>{q}</button>)}</div>
    </aside>
  );
}
