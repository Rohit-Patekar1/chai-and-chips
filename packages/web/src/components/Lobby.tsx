import { ls } from '../storage';
import React, { useEffect, useState } from 'react';
import type { LobbyTable, User } from '../types';
import type { Transport } from '../transport';
import { PracticeTransport } from '../transport';
import { api } from '../api';
import { fmt, short, AVATARS, AVATAR_BG, GAME_NAME } from '../format';
import { FriendsTab } from './Friends';
import { Replay } from './Replay';
import { useInstall } from '../install';
import { Icon, useToasts, Modal } from './ui';
import { Card } from './Card';

interface Props {
  transport: Transport; user: User; wallet: number | null;
  onOpen: (tableId: string) => void; onLogout: () => void; onWallet: (n: number) => void;
  seat: { tableId: string; name: string } | null;
  lastTable?: { tableId: string; name: string } | null;
}

type Tab = 'tables' | 'private' | 'friends' | 'stats' | 'history' | 'top' | 'rules';

export function Lobby({ transport, user, wallet, onOpen, onLogout, onWallet, seat, lastTable }: Props) {
  const practice = transport.kind === 'practice';
  const install = useInstall();
  const [iosHelp, setIosHelp] = useState(false);
  const [tab, setTab] = useState<Tab>('tables');
  const [tables, setTables] = useState<LobbyTable[]>([]);
  const [bonusAt, setBonusAt] = useState<string | null>(ls.getItem('cc.bonusAt'));
  const { toasts, toast } = useToasts();

  useEffect(() => {
    const off = transport.on('lobby:tables', setTables);
    const sub = () => transport.emit<LobbyTable[]>('lobby:subscribe').then(setTables).catch(() => undefined);
    const off2 = transport.on('reconnected', sub);
    sub();
    const t = practice ? setInterval(sub, 2000) : null;
    return () => { off(); off2(); if (t) clearInterval(t); };
  }, [transport, practice]);

  const claim = async () => {
    try {
      const r = await api<{ ok: boolean; nextAt: string; chips: number }>('bonus', {});
      ls.setItem('cc.bonusAt', r.nextAt); setBonusAt(r.nextAt);
      if (r.ok) { onWallet(r.chips); toast(`Free chips added. Wallet: ${fmt(r.chips)}`, 'ok'); }
      else toast(`Next free chips at ${new Date(r.nextAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, 'info');
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const bonusReady = !bonusAt || new Date(bonusAt) <= new Date();

  const quickPlay = (game: 'holdem' | 'teenpatti') => {
    const list = tables.filter((t) => t.game === game && !t.isPrivate && t.players < t.maxSeats && (wallet === null || t.minBuyIn <= wallet))
      .sort((a, b) => b.humans - a.humans || a.minBuyIn - b.minBuyIn);
    if (list[0]) onOpen(list[0].id); else toast('No open table fits your wallet right now', 'info');
  };

  return (
    <div className="lobby">
      <header className="lobby-top">
        <div className="brand"><span className="brand-chip">C</span><span>Chai <i>&amp;</i> Chips</span></div>
        <div className="wallet" title={practice ? 'Practice chips' : 'Your play chips'}><span className="coin" />{fmt(wallet)}{practice && <em>practice</em>}</div>
        {!practice && (
          <button className={`btn small ${bonusReady ? 'gold pulse' : 'ghost'}`} onClick={claim}><Icon name="gift" /> {bonusReady ? 'Free chips' : 'Bonus'}</button>
        )}
        {practice && (
          <button className="btn small ghost" onClick={() => { ls.setItem('cc.practice.wallet', '100000'); onWallet(100000); toast('Practice chips reset', 'ok'); }}>Reset chips</button>
        )}
        {install.available && (
          <button className="btn small ghost install-btn" onClick={async () => { if (install.ios) setIosHelp(true); else if (await install.prompt()) toast('Added to your home screen', 'ok'); }}>
            <Icon name="download" /><span className="hide-sm">Install app</span>
          </button>
        )}
        <div className="me-chip">
          <span className="mini-av" style={{ background: AVATAR_BG[user.avatar % 12] }}>{AVATARS[user.avatar % 12]}</span>
          <span className="hide-sm">{user.username}</span>
          <button className="icon-btn" title={practice ? 'Leave practice' : 'Sign out'} onClick={onLogout}><Icon name="logout" /></button>
        </div>
      </header>

      {iosHelp && (
        <Modal title="Add Chai & Chips to your home screen" onClose={() => setIosHelp(false)}>
          <ol className="ios-steps">
            <li>Tap the <b>Share</b> button in Safari’s toolbar (the square with an arrow).</li>
            <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
            <li>Tap <b>Add</b>. The game opens full screen from its new icon.</li>
          </ol>
          <button className="btn gold wide" onClick={() => setIosHelp(false)}>Got it</button>
        </Modal>
      )}
      {seat && (
        <button className="rejoin" onClick={() => onOpen(seat.tableId)}><Icon name="play" /> You’re seated at <b>{seat.name}</b>. Tap to go back.</button>
      )}
      {!seat && lastTable && (
        <button className="rejoin soft" onClick={() => onOpen(lastTable.tableId)}><Icon name="history" /> Back to <b>{lastTable.name}</b>, where you last played</button>
      )}

      <section className="hero">
        <div className="hero-text">
          <h1>Deal in with friends.</h1>
          <p>{practice ? 'Practice Teen Patti and Texas Hold’em against bots. Your progress stays on this device.' : 'Teen Patti and Texas Hold’em at live tables. Talk, see each other, and keep your chips and history between games.'}</p>
          <div className="hero-btns">
            <button className="btn gold big" onClick={() => quickPlay('teenpatti')}>Play Teen Patti</button>
            <button className="btn big" onClick={() => quickPlay('holdem')}>Play Hold’em</button>
          </div>
        </div>
        <div className="hero-cards" aria-hidden>
          <Card card="As" size="lg" style={{ transform: 'rotate(-14deg) translateY(10px)' }} />
          <Card card="Ah" size="lg" style={{ transform: 'rotate(-2deg)' }} />
          <Card card="Ad" size="lg" style={{ transform: 'rotate(11deg) translateY(10px)' }} />
        </div>
      </section>

      <nav className="tabs">
        {([['tables', 'Tables'], ...(practice ? [] : [['private', 'Private game'], ['friends', 'Friends']]), ['history', 'History'], ...(practice ? [] : [['stats', 'Stats'], ['top', 'Leaderboard']]), ['rules', 'How to play']] as [Tab, string][]).map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>

      <main className="tab-body">
        {tab === 'tables' && (
          <div className="table-grid">
            {tables.map((t) => (
              <button key={t.id} className={`table-card g-${t.game}`} onClick={() => onOpen(t.id)}>
                <div className="tc-top"><span className={`game-badge ${t.game}`}>{GAME_NAME[t.game]}</span>{t.variant && t.variant !== 'classic' && <span className="mode-badge">{MODE_NAME[t.variant]}</span>}<span className="tc-seats">{t.players}/{t.maxSeats}</span></div>
                <div className="tc-name">{t.name}</div>
                <div className="tc-stakes">{t.stakes}</div>
                <div className="tc-foot">
                  <span>Buy-in {short(t.minBuyIn)}–{short(t.maxBuyIn)}</span>
                  <span className="dots">{Array.from({ length: t.maxSeats }, (_, i) => <i key={i} className={i < t.humans ? 'h' : i < t.players ? 'b' : ''} />)}</span>
                </div>
              </button>
            ))}
            {!tables.length && <p className="muted">Loading tables…</p>}
          </div>
        )}
        {tab === 'private' && <PrivateGame transport={transport} onOpen={onOpen} toast={toast} />}
        {tab === 'history' && <History practice={practice} me={user.username} />}
        {tab === 'stats' && <Stats />}
        {tab === 'friends' && <FriendsTab transport={transport} onOpen={onOpen} toast={toast} />}
        {tab === 'top' && <Leaderboard me={user.username} />}
        {tab === 'rules' && <Rules />}
      </main>

      <footer className="lobby-foot">Play chips only. There is no real money here: chips can’t be bought, sold, won as prizes or cashed out.</footer>
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </div>
  );
}

const MODE_HELP: Record<string, string> = {
  classic: 'Normal rankings: trail is the best hand.',
  muflis: 'Lowball: the rankings turn over and the lowest hand wins. 5-3-2 of mixed suits is the best hand.',
  ak47: 'Every Ace, King, Four and Seven is wild and counts as whatever card helps you most.',
  joker: 'One card is turned face up after the deal. Every card of its rank is wild.',
};
const MODE_NAME: Record<string, string> = { classic: 'Classic', muflis: 'Muflis', ak47: 'AK47', joker: 'Joker' };

function PrivateGame({ transport, onOpen, toast }: { transport: Transport; onOpen: (id: string) => void; toast: (t: string, k?: any) => void }) {
  const [game, setGame] = useState<'teenpatti' | 'holdem'>('teenpatti');
  const [boot, setBoot] = useState(10);
  const [variant, setVariant] = useState<'classic' | 'muflis' | 'ak47' | 'joker'>('classic');
  const [bb, setBb] = useState(20);
  const [bots, setBots] = useState(false);
  const [name, setName] = useState('Friday night game');
  const [code, setCode] = useState('');
  const create = async () => {
    try {
      const r = await transport.emit<{ tableId: string; code: string }>('table:create', { game, boot, bigBlind: bb, bots, name, variant });
      toast(`Table ready. Code ${r.code}`, 'ok');
      onOpen(r.tableId);
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const join = async () => {
    try {
      const r = await transport.emit<{ tableId: string }>('table:watch', { code });
      onOpen(r.tableId);
    } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <div className="private">
      <div className="panel">
        <h3>Start a private table</h3>
        <p className="muted">You get a code and a link to send your friends.</p>
        <div className="seg">
          <button className={game === 'teenpatti' ? 'on' : ''} onClick={() => setGame('teenpatti')}>Teen Patti</button>
          <button className={game === 'holdem' ? 'on' : ''} onClick={() => setGame('holdem')}>Hold’em</button>
        </div>
        <label>Table name<input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} /></label>
        {game === 'teenpatti'
          ? <>
            <label>Mode<select value={variant} onChange={(e) => setVariant(e.target.value as any)}>
              <option value="classic">Classic</option>
              <option value="muflis">Muflis (lowest hand wins)</option>
              <option value="ak47">AK47 (A, K, 4, 7 are wild)</option>
              <option value="joker">Joker (a face-up card makes its rank wild)</option>
            </select></label>
            <p className="muted small mode-help">{MODE_HELP[variant]}</p>
            <label>Boot<select value={boot} onChange={(e) => setBoot(Number(e.target.value))}>{[5, 10, 25, 50, 100, 250].map((b) => <option key={b} value={b}>{b} (buy-in from {short(b * 512 + b * 64 + b)})</option>)}</select></label>
          </>
          : <label>Blinds<select value={bb} onChange={(e) => setBb(Number(e.target.value))}>{[10, 20, 50, 100, 200, 500].map((b) => <option key={b} value={b}>{b / 2}/{b} (buy-in {short(b * 40)}–{short(b * 200)})</option>)}</select></label>}
        <label className="check"><input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} /> Fill empty seats with bots</label>
        <button className="btn gold" onClick={create}>Create table</button>
      </div>
      <div className="panel">
        <h3>Join with a code</h3>
        <input className="code-input" value={code} maxLength={6} placeholder="ABC123" onChange={(e) => setCode(e.target.value.toUpperCase())} />
        <button className="btn" disabled={code.length !== 6} onClick={join}>Join table</button>
      </div>
    </div>
  );
}

function History({ practice, me }: { practice: boolean; me: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [replay, setReplay] = useState<any | null>(null);
  useEffect(() => {
    if (practice) setRows(PracticeTransport.history());
    else api('history').then(setRows).catch(() => setRows([]));
  }, [practice]);
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">No hands yet. Your last 30 hands show up here.</p>;
  return (
    <div className="history">
      {rows.map((h) => (
        <div key={h.id} className="hist-row" onClick={() => setOpen(open === h.id ? null : h.id)}>
          <div className="hist-main">
            <span className={`game-badge ${h.game}`}>{h.game === 'holdem' ? 'HE' : 'TP'}</span>
            <span className="hist-table">{h.table} · #{h.summary?.handNo}</span>
            <span className="hist-time">{new Date(h.endedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
            <b className={h.net > 0 ? 'pos' : h.net < 0 ? 'neg' : ''}>{h.net > 0 ? '+' : ''}{fmt(h.net)}</b>
          </div>
          {open === h.id && (
            <div className="hist-detail">
              <button className="btn small gold replay-btn" onClick={(e) => { e.stopPropagation(); setReplay(h); }}><Icon name="play" /> Replay this hand</button>
              {h.summary.board?.length > 0 && <div className="hist-board">{h.summary.board.map((c: string) => <Card key={c} card={c} size="xs" />)}</div>}
              {h.summary.players.map((p: any) => (
                <div key={p.seat} className="hist-player">
                  <span className="hp-name">{p.you ? 'You' : p.name}</span>
                  <span className="hp-cards">{p.cards ? p.cards.map((c: string) => <Card key={c} card={c} size="xs" />) : <span className="muted">hidden</span>}</span>
                  <span className="muted">{p.handName ?? ''}</span>
                  <b className={p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}>{p.net > 0 ? '+' : ''}{fmt(p.net)}</b>
                </div>
              ))}
              <div className="hist-log">{h.summary.log.filter((e: any) => e.name).map((e: any, i: number) => (
                <span key={i}>{e.name === me ? 'You' : e.name?.replace(' (bot)', '')} {e.type}{e.amount ? ` ${fmt(e.amount)}` : ''}</span>
              ))}</div>
            </div>
          )}
        </div>
      ))}
      {replay && <Replay hand={replay} onClose={() => setReplay(null)} />}
    </div>
  );
}

function Stats() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api('stats').then(setRows).catch(() => setRows([])); }, []);
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">Play a few hands to see your stats.</p>;
  return (
    <div className="stats">
      {rows.map((s) => (
        <div key={s.game} className="panel stat-card">
          <h3>{GAME_NAME[s.game as 'holdem']}</h3>
          <div className="stat-grid">
            <div><b>{fmt(s.hands)}</b><span>hands</span></div>
            <div><b>{s.hands ? Math.round((100 * s.won) / s.hands) : 0}%</b><span>won</span></div>
            <div><b className={s.net >= 0 ? 'pos' : 'neg'}>{s.net >= 0 ? '+' : ''}{fmt(s.net)}</b><span>net chips</span></div>
            <div><b>{fmt(s.biggestPot)}</b><span>biggest pot won</span></div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Leaderboard({ me }: { me: string }) {
  const [period, setPeriod] = useState<'week' | 'all'>('week');
  const [scope, setScope] = useState<'everyone' | 'friends'>('everyone');
  const [data, setData] = useState<{ since: string | null; rows: any[] } | null>(null);
  useEffect(() => {
    setData(null);
    api<{ since: string | null; rows: any[] }>(`leaderboard?period=${period}&scope=${scope}`).then(setData).catch(() => setData({ since: null, rows: [] }));
  }, [period, scope]);
  return (
    <div className="leaderboard">
      <div className="lb-controls">
        <div className="seg">
          <button className={period === 'week' ? 'on' : ''} onClick={() => setPeriod('week')}>This week</button>
          <button className={period === 'all' ? 'on' : ''} onClick={() => setPeriod('all')}>All time</button>
        </div>
        <div className="seg">
          <button className={scope === 'everyone' ? 'on' : ''} onClick={() => setScope('everyone')}>Everyone</button>
          <button className={scope === 'friends' ? 'on' : ''} onClick={() => setScope('friends')}>Friends</button>
        </div>
      </div>
      <p className="muted small">{period === 'week' ? 'Chips won at tables since Monday. Starts over every Monday at midnight India time.' : 'Total chips held, wallet and seat.'}</p>
      {!data && <p className="muted">Loading…</p>}
      {data && !data.rows.length && <p className="muted">{period === 'week' ? 'No hands played yet this week.' : 'Nobody here yet.'}</p>}
      <ol className="leaders">
        {data?.rows.map((r, i) => (
          <li key={r.username} className={r.username === me ? 'me' : ''}>
            <span className="rank">{i + 1}</span>
            <span className="mini-av" style={{ background: AVATAR_BG[r.avatar % 12] }}>{AVATARS[r.avatar % 12]}</span>
            <span className="ln">{r.username}{period === 'week' && <small> · {r.hands} hands</small>}</span>
            {period === 'week'
              ? <b className={r.net >= 0 ? 'up' : 'down'}>{r.net >= 0 ? '+' : '−'}<span className="coin" />{fmt(Math.abs(r.net))}</b>
              : <b><span className="coin" />{fmt(r.chips)}</b>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Rules() {
  return (
    <div className="rules">
      <div className="panel">
        <h3>Teen Patti</h3>
        <ol>
          <li>Everyone puts the <b>boot</b> in the pot and gets 3 cards face down. You start <b>blind</b>.</li>
          <li>On your turn: blind players bet the stake or twice it. Once you <b>see</b> your cards, you play <b>chaal</b>: twice or four times the stake.</li>
          <li><b>Show</b> when only two are left. <b>Side show</b>: a seen player asks the previous seen player to compare; the lower hand packs (on a tie, the asker packs).</li>
          <li>When the pot reaches the pot limit, everyone left shows and the best hand wins.</li>
        </ol>
        <p className="rank-list">Trail (three of a kind) › Pure sequence › Sequence › Color › Pair › High card. A‑K‑Q is the top sequence, then A‑2‑3.</p>
        <p className="rank-list"><b>Modes</b> for private tables: <b>Muflis</b>, the lowest hand wins. <b>AK47</b>, every A, K, 4 and 7 is wild. <b>Joker</b>, one card is turned face up and its rank is wild. A wild card counts as whatever card helps you most.</p>
      </div>
      <div className="panel">
        <h3>Texas Hold’em</h3>
        <ol>
          <li>Two cards each, then betting. The small and big blinds move round with the dealer button.</li>
          <li>Three cards on the flop, one on the turn, one on the river, with a betting round after each.</li>
          <li>Make the best five-card hand from your two cards and the five on the board.</li>
          <li>All-in players can only win what they matched; the rest goes into side pots.</li>
        </ol>
        <p className="rank-list">Straight flush › Four of a kind › Full house › Flush › Straight › Three of a kind › Two pair › Pair › High card.</p>
      </div>
      <div className="panel">
        <h3>Good to know</h3>
        <ul>
          <li>You have {20} seconds per turn. Two missed turns in a row sit you out.</li>
          <li>If your connection drops, your seat waits for you. Reopen the game to carry on.</li>
          <li>Turn on your mic or camera at the table to talk with the others. Tap a player’s mic to mute them for you.</li>
          <li>Free chips every 24 hours, or straight away if you run out.</li>
        </ul>
      </div>
    </div>
  );
}
