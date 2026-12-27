import React, { useEffect, useRef } from 'react';
import { AVATARS, AVATAR_BG } from '../format';

interface Props { avatar: number; size?: number; video?: MediaStream | null; mirrored?: boolean; ring?: number | null; urgent?: boolean; muted?: boolean }

/** Round avatar; shows live video when there is any, and a turn-timer ring when `ring` (0..1 left) is set. */
export function Avatar({ avatar, size = 64, video, mirrored, ring, urgent }: Props) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (v.current && video && v.current.srcObject !== video) v.current.srcObject = video;
  }, [video]);
  const hasVideo = !!video && video.getVideoTracks().some((t) => t.readyState === 'live');
  const r = size / 2 + 4; const c = 2 * Math.PI * r;
  return (
    <div className={`avatar ${hasVideo ? 'has-video' : ''}`} style={{ width: hasVideo ? size * 1.5 : size, height: hasVideo ? size * 1.15 : size, background: AVATAR_BG[avatar % 12] }}>
      {hasVideo ? <video ref={v} autoPlay playsInline muted className={mirrored ? 'mirror' : ''} /> : <span style={{ fontSize: size * 0.52 }}>{AVATARS[avatar % 12]}</span>}
      {ring != null && hasVideo && <div className={`vring ${urgent ? 'urgent' : ''}`}><i style={{ width: `${Math.max(0, Math.min(1, ring)) * 100}%` }} /></div>}
      {ring != null && !hasVideo && (
        <svg className={`ring ${urgent ? 'urgent' : ''}`} width={size + 12} height={size + 12} viewBox={`0 0 ${size + 12} ${size + 12}`}>
          <circle cx={size / 2 + 6} cy={size / 2 + 6} r={r} className="ring-track" />
          <circle cx={size / 2 + 6} cy={size / 2 + 6} r={r} className="ring-bar" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, ring)))} />
        </svg>
      )}
    </div>
  );
}

/** Plays a remote person's audio (separate from their video so audio works with the camera off). */
export function PeerAudio({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const a = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (a.current && a.current.srcObject !== stream) a.current.srcObject = stream; }, [stream]);
  useEffect(() => { if (a.current) a.current.muted = muted; }, [muted]);
  return <audio ref={a} autoPlay playsInline />;
}
