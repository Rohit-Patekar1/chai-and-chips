import { ls } from './storage';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, serverOnline, session } from './api';
import { OnlineTransport, PracticeTransport, Transport } from './transport';
import type { User } from './types';
import { Auth } from './components/Auth';
import { Lobby } from './components/Lobby';
import { TableScreen } from './components/TableScreen';
import { InviteBanner, Invite } from './components/Friends';

type Route = { name: 'lobby' } | { name: 'table'; id: string } | { name: 'join'; code: string };
function parseHash(): Route {
  const h = location.hash.replace(/^#\/?/, '');
  const [a, b] = h.split('/');
  if (a === 'table' && b) return { name: 'table', id: b };
  if (a === 'join' && b) return { name: 'join', code: b.toUpperCase() };
  return { name: 'lobby' };
}

export function App() {
  const [online, setOnline] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(session.token ? session.user : null);
  const [practice, setPractice] = useState<{ name: string; avatar: number } | null>(null);
  const [route, setRoute] = useState<Route>(parseHash());
  const [wallet, setWallet] = useState<number | null>(null);
  const [seat, setSeat] = useState<{ tableId: string; name: string } | null>(null);
  const [connected, setConnected] = useState(true);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [lastTable, setLastTable] = useState<{ tableId: string; name: string } | null>(null);

  useEffect(() => { serverOnline().then(setOnline); }, []);
  useEffect(() => { const f = () => setRoute(parseHash()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);

  const transport: Transport | null = useMemo(() => {
    if (practice) return new PracticeTransport(practice.name, practice.avatar);
    if (user && session.token && online) return new OnlineTransport(session.token);
    return null;
  }, [practice, user, online]);
  useEffect(() => () => transport?.close(), [transport]);

  const me: User | null = practice ? { id: 'you', username: practice.name, avatar: practice.avatar } : user;

  // Wallet and connection status.
  useEffect(() => {
    if (!transport) return;
    const offs = [
      transport.on('wallet', (w) => { if (w?.chips != null) setWallet(w.chips); if (w && 'seat' in w) setSeat(w.seat); }),
      transport.on('status', (s) => setConnected(s.connected)),
      transport.on('auth:error', () => { session.clear(); setUser(null); }),
      transport.on('invite', (i: Invite) => setInvite(i)),
    ];
    if (transport.kind === 'practice') setWallet(Number(ls.getItem('cc.practice.wallet') || 100000));
    else api('me').then((r) => { setWallet(r.chips); setSeat(r.seat); setLastTable(r.lastTable ?? null); }).catch(() => { if (!session.token) setUser(null); });
    return () => offs.forEach((f) => f());
  }, [transport]);

  // Invite links: #/join/CODE opens the private table.
  useEffect(() => {
    if (route.name !== 'join' || !transport || transport.kind !== 'online') return;
    transport.emit<{ tableId: string }>('table:watch', { code: route.code })
      .then((r) => { location.hash = `#/table/${r.tableId}`; })
      .catch(() => { location.hash = '#/'; });
  }, [route, transport]);

  const open = useCallback((id: string) => { location.hash = `#/table/${id}`; }, []);
  const exit = useCallback(() => { location.hash = '#/'; }, []);

  if (!transport || !me) {
    return <Auth online={online}
      onAuthed={(token, u) => { session.save(token, u); setUser(u); }}
      onPractice={(name, avatar) => { setPractice({ name, avatar }); location.hash = '#/'; }} />;
  }

  return (
    <>
      {!connected && transport.kind === 'online' && <div className="conn-banner">Reconnecting… your seat is kept for you.</div>}
      {invite && invite.table && !(route.name === 'table' && route.id === invite.table.tableId) && (
        <InviteBanner invite={invite} onDismiss={() => setInvite(null)}
          onJoin={() => { const id = invite.table!.tableId; setInvite(null); open(id); }} />
      )}
      {route.name === 'table'
        ? <TableScreen key={route.id} transport={transport} user={me} tableId={route.id} wallet={wallet} onExit={exit} />
        : <Lobby transport={transport} user={me} wallet={wallet} seat={seat} lastTable={lastTable} onOpen={open} onWallet={setWallet}
            onLogout={() => { if (practice) setPractice(null); else { session.clear(); setUser(null); } location.hash = '#/'; }} />}
    </>
  );
}
