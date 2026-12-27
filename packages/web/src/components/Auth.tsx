import React, { useState } from 'react';
import { api } from '../api';
import type { User } from '../types';
import { AVATARS, AVATAR_BG } from '../format';
import { Card } from './Card';

interface Props { online: boolean | null; onAuthed: (token: string, user: User) => void; onPractice: (name: string, avatar: number) => void }

export function Auth({ online, onAuthed, onPractice }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [avatar, setAvatar] = useState(Math.floor(Math.random() * 12));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ token: string; user: User }>(`auth/${mode}`, mode === 'register' ? { username, password, avatar } : { username, password });
      onAuthed(r.token, r.user);
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="auth">
      <div className="auth-art" aria-hidden>
        <div className="fan">
          <Card card="Kh" size="lg" /><Card card="Kd" size="lg" /><Card card="Ks" size="lg" />
        </div>
      </div>
      <div className="auth-box">
        <div className="brand big"><span className="brand-chip">C</span><span>Chai <i>&amp;</i> Chips</span></div>
        <p className="tag-line">Teen Patti and Texas Hold’em with your friends, live.</p>

        {online === false && (import.meta.env.VITE_DEMO
          ? <div className="notice">This preview runs the practice tables against bots, with the same rules and table code as the online game. Accounts, online tables with friends, voice and video run on the game server.</div>
          : <div className="notice">The game server isn’t reachable from here, so online play is off. You can still practise against bots.</div>)}

        {online !== false && (
          <form onSubmit={submit}>
            <div className="seg">
              <button type="button" className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>New player</button>
              <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Sign in</button>
            </div>
            <label>Username<input value={username} autoComplete="username" onChange={(e) => setUsername(e.target.value)} placeholder="3-16 letters or numbers" /></label>
            <label>Password<input type="password" value={password} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} onChange={(e) => setPassword(e.target.value)} placeholder="At least 6 characters" /></label>
            {mode === 'register' && (
              <div className="avatar-pick">
                {AVATARS.map((a, i) => (
                  <button type="button" key={i} className={avatar === i ? 'on' : ''} style={{ background: AVATAR_BG[i] }} onClick={() => setAvatar(i)}>{a}</button>
                ))}
              </div>
            )}
            {error && <div className="error">{error}</div>}
            <button className="btn gold big wide" disabled={busy || !username || !password}>{mode === 'register' ? 'Create account' : 'Sign in'}</button>
            {mode === 'register' && <p className="hint">You start with 50,000 play chips, plus free chips every day.</p>}
          </form>
        )}
        <div className="or"><span>or</span></div>
        <button className="btn wide" onClick={() => onPractice(username || 'You', avatar)}>Practise against bots (no account)</button>
        <p className="fine">Play chips only. No real money: chips can’t be bought, sold or cashed out.</p>
      </div>
    </div>
  );
}
