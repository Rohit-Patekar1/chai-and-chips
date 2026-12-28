import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { Transport } from '../transport';
import { AVATARS, AVATAR_BG } from '../format';
import { Icon } from './ui';

export interface Friend {
  userId: string; username: string; avatar: number; online: boolean;
  table: { tableId: string; name: string; game: string; stakes: string; players: number; maxSeats: number } | null;
  atPrivateTable: boolean;
}
interface Lists { friends: Friend[]; incoming: Person[]; outgoing: Person[] }
interface Person { userId: string; username: string; avatar: number }
interface Recent extends Person { status: 'friend' | 'requested' | 'asked-you' | 'none'; online: boolean }

const Av = ({ p }: { p: { avatar: number } }) => <span className="mini-av" style={{ background: AVATAR_BG[p.avatar % 12] }}>{AVATARS[p.avatar % 12]}</span>;

/** Keeps the friends list fresh: loads it, and reloads when the server says something changed. */
export function useFriends(transport: Transport | null) {
  const [lists, setLists] = useState<Lists | null>(null);
  const load = useCallback(() => { api<Lists>('friends').then(setLists).catch(() => setLists((x) => x ?? { friends: [], incoming: [], outgoing: [] })); }, []);
  useEffect(() => {
    if (!transport || transport.kind !== 'online') return;
    load();
    const offs = [transport.on('friends:changed', load), transport.on('reconnected', load)];
    const t = setInterval(load, 30000);
    return () => { offs.forEach((f) => f()); clearInterval(t); };
  }, [transport, load]);
  return { lists, reload: load };
}

export function FriendsTab({ transport, onOpen, toast }: { transport: Transport; onOpen: (id: string) => void; toast: (t: string, k?: any) => void }) {
  const { lists, reload } = useFriends(transport);
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [name, setName] = useState('');
  const loadRecent = useCallback(() => { api<Recent[]>('recent-players').then(setRecent).catch(() => setRecent([])); }, []);
  useEffect(() => { loadRecent(); }, [loadRecent]);
  const call = async (path: string, body: unknown, ok?: string) => {
    try { const r = await api<any>(path, body); if (ok) toast(r?.result === 'accepted' ? 'You are now friends' : ok, 'ok'); reload(); loadRecent(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  if (!lists) return <p className="muted">Loading…</p>;
  return (
    <div className="friends">
      <div className="panel">
        <h3>Add a friend</h3>
        <form className="add-friend" onSubmit={(e) => { e.preventDefault(); if (name.trim()) call('friends/request', { username: name.trim() }, 'Friend request sent').then(() => setName('')); }}>
          <input value={name} maxLength={16} placeholder="Their player name" onChange={(e) => setName(e.target.value)} />
          <button className="btn gold" disabled={!name.trim()}>Add</button>
        </form>
        {lists.incoming.length > 0 && <>
          <h4>Asked to be your friend</h4>
          {lists.incoming.map((p) => (
            <div key={p.userId} className="friend-row"><Av p={p} /><span className="fn">{p.username}</span>
              <button className="btn small gold" onClick={() => call('friends/respond', { userId: p.userId, accept: true }, 'You are now friends')}>Accept</button>
              <button className="btn small ghost" onClick={() => call('friends/respond', { userId: p.userId, accept: false })}>Decline</button>
            </div>
          ))}
        </>}
        {lists.outgoing.length > 0 && <>
          <h4>Waiting for them</h4>
          {lists.outgoing.map((p) => (
            <div key={p.userId} className="friend-row"><Av p={p} /><span className="fn">{p.username}</span>
              <button className="btn small ghost" onClick={() => call('friends/remove', { userId: p.userId })}>Cancel</button>
            </div>
          ))}
        </>}
      </div>
      <div className="panel">
        <h3>Friends {lists.friends.length > 0 && <span className="muted">· {lists.friends.filter((f) => f.online).length} online</span>}</h3>
        {!lists.friends.length && <p className="muted">No friends yet. Add someone by name, or from the people you played with below.</p>}
        {lists.friends.map((f) => (
          <div key={f.userId} className="friend-row">
            <Av p={f} /><i className={`dot ${f.online ? 'on' : ''}`} />
            <span className="fn">{f.username}<small>{f.table ? `Playing at ${f.table.name}` : f.atPrivateTable ? 'At a private table' : f.online ? 'Online' : 'Offline'}</small></span>
            {f.table && f.table.players < f.table.maxSeats && <button className="btn small" onClick={() => onOpen(f.table!.tableId)}>Join</button>}
            <button className="icon-btn" title={`Remove ${f.username}`} onClick={() => { if (confirmRemove(f.username)) call('friends/remove', { userId: f.userId }); }}><Icon name="close" /></button>
          </div>
        ))}
      </div>
      {recent && recent.length > 0 && (
        <div className="panel">
          <h3>Played with recently</h3>
          {recent.map((p) => (
            <div key={p.userId} className="friend-row">
              <Av p={p} /><i className={`dot ${p.online ? 'on' : ''}`} /><span className="fn">{p.username}</span>
              {p.status === 'none' && <button className="btn small" onClick={() => call('friends/request', { userId: p.userId }, 'Friend request sent')}>Add friend</button>}
              {p.status === 'requested' && <span className="muted small">Request sent</span>}
              {p.status === 'asked-you' && <button className="btn small gold" onClick={() => call('friends/respond', { userId: p.userId, accept: true }, 'You are now friends')}>Accept</button>}
              {p.status === 'friend' && <span className="muted small">Friend</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// A tap in the list asks once before removing a friend.
let lastAsk = '';
function confirmRemove(name: string) {
  if (lastAsk === name) { lastAsk = ''; return true; }
  lastAsk = name; setTimeout(() => { if (lastAsk === name) lastAsk = ''; }, 3000);
  return false;
}

/** At a table: pick online friends to invite. */
export function InvitePicker({ transport, onClose, toast }: { transport: Transport; onClose: () => void; toast: (t: string, k?: any) => void }) {
  const { lists } = useFriends(transport);
  const [sent, setSent] = useState<Set<string>>(new Set());
  const invite = async (f: Friend) => {
    try { await transport.emit('friend:invite', { userId: f.userId }); setSent((s) => new Set(s).add(f.userId)); toast(`Invite sent to ${f.username}`, 'ok'); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const online = lists?.friends.filter((f) => f.online) ?? [];
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal invite-modal" onClick={(e) => e.stopPropagation()}>
        <h3>Invite friends</h3>
        {!lists && <p className="muted">Loading…</p>}
        {lists && !online.length && <p className="muted">None of your friends are online. Copy the invite link instead and send it to them.</p>}
        {online.map((f) => (
          <div key={f.userId} className="friend-row">
            <Av p={f} /><i className="dot on" /><span className="fn">{f.username}<small>{f.table ? `At ${f.table.name}` : f.atPrivateTable ? 'At a private table' : 'In the lobby'}</small></span>
            <button className="btn small gold" disabled={sent.has(f.userId)} onClick={() => invite(f)}>{sent.has(f.userId) ? 'Sent' : 'Invite'}</button>
          </div>
        ))}
        <button className="btn wide" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}

export interface Invite { from: Person; table: { tableId: string; name: string; game: string; stakes: string } | null; code: string | null; at: number }

/** A friend's invite: shows over any screen for a minute. */
export function InviteBanner({ invite, onJoin, onDismiss }: { invite: Invite; onJoin: () => void; onDismiss: () => void }) {
  useEffect(() => { const t = setTimeout(onDismiss, 60000); return () => clearTimeout(t); }, [invite, onDismiss]);
  if (!invite.table) return null;
  return (
    <div className="invite-banner" role="alert">
      <Av p={invite.from} />
      <span><b>{invite.from.username}</b> invited you to <b>{invite.table.name}</b><small>{invite.table.game === 'holdem' ? 'Hold’em' : 'Teen Patti'} · {invite.table.stakes}</small></span>
      <button className="btn small gold" onClick={onJoin}>Join</button>
      <button className="icon-btn" title="Not now" onClick={onDismiss}><Icon name="close" /></button>
    </div>
  );
}
