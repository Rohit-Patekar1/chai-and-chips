import type { OnlineTransport } from './transport';
import { api } from './api';

/**
 * Table voice and video. Every person in the call connects directly to every other (a mesh),
 * which suits a card table of up to 9. The game server only passes the connection messages along.
 * Each connection carries one audio and one video slot from the start, so turning the mic or camera
 * on later only swaps a track in, with no renegotiation.
 */
export interface Peer {
  userId: string;
  name: string;
  mic: boolean;
  cam: boolean;
  stream: MediaStream;
  mutedByMe: boolean;
  state: RTCPeerConnectionState | 'new';
}

export class TableCall {
  peers = new Map<string, Peer>();
  local: MediaStream = new MediaStream();
  mic = false;
  cam = false;
  joined = false;
  error = '';
  private pcs = new Map<string, RTCPeerConnection>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private offs: (() => void)[] = [];
  private ice: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  private audioTrack: MediaStreamTrack | null = null;
  private videoTrack: MediaStreamTrack | null = null;

  constructor(private t: OnlineTransport, private tableId: string, private onChange: () => void) {}

  async join(opts: { mic: boolean; cam: boolean }) {
    if (this.joined) return;
    this.error = '';
    try { const cfg = await api<{ iceServers: RTCIceServer[] }>('rtc-config'); if (cfg.iceServers?.length) this.ice = cfg.iceServers; } catch { /* keep STUN */ }
    if (opts.mic) await this.enableMic().catch((e) => { this.error = e.message; });
    if (opts.cam) await this.enableCam().catch((e) => { this.error = e.message; });
    this.offs.push(
      this.t.on('rtc:peer-joined', (p) => { this.addPeer(p.userId, p.name, p.mic, p.cam); this.onChange(); }),
      this.t.on('rtc:peer-left', (p) => { this.dropPeer(p.userId); this.onChange(); }),
      this.t.on('rtc:peer-state', (p) => { const x = this.peers.get(p.userId); if (x) { x.mic = p.mic; x.cam = p.cam; this.onChange(); } }),
      this.t.on('rtc:signal', (m) => this.onSignal(m.from, m.data)),
      this.t.on('rtc:kicked', () => { this.leave(); this.error = 'You joined the call from another tab'; this.onChange(); }),
      this.t.on('reconnected', () => { if (this.joined) this.rejoin(); }),
    );
    const r = await this.t.emit<{ peers: { userId: string; name: string; mic: boolean; cam: boolean }[] }>('rtc:join', { tableId: this.tableId, mic: this.mic, cam: this.cam });
    this.joined = true;
    // The newcomer calls everyone already in the room.
    for (const p of r.peers) { this.addPeer(p.userId, p.name, p.mic, p.cam); this.call(p.userId); }
    this.onChange();
  }

  private async rejoin() {
    for (const id of [...this.peers.keys()]) this.dropPeer(id);
    try {
      const r = await this.t.emit<{ peers: { userId: string; name: string; mic: boolean; cam: boolean }[] }>('rtc:join', { tableId: this.tableId, mic: this.mic, cam: this.cam });
      for (const p of r.peers) { this.addPeer(p.userId, p.name, p.mic, p.cam); this.call(p.userId); }
    } catch { /* will retry on next reconnect */ }
    this.onChange();
  }

  leave() {
    if (this.joined) this.t.emit('rtc:leave').catch(() => undefined);
    this.joined = false;
    this.offs.forEach((f) => f()); this.offs = [];
    for (const id of [...this.peers.keys()]) this.dropPeer(id);
    this.audioTrack?.stop(); this.videoTrack?.stop();
    this.audioTrack = null; this.videoTrack = null;
    this.local = new MediaStream();
    this.mic = false; this.cam = false;
    this.onChange();
  }

  async enableMic() {
    if (!this.audioTrack) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        .catch(() => { throw new Error('Microphone permission was blocked'); });
      this.audioTrack = s.getAudioTracks()[0];
      this.local.addTrack(this.audioTrack);
      this.replace('audio', this.audioTrack);
    }
    this.audioTrack.enabled = true;
    this.mic = true;
    this.pushState();
  }
  disableMic() {
    if (this.audioTrack) this.audioTrack.enabled = false;
    this.mic = false;
    this.pushState();
  }
  async enableCam() {
    const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 320 }, frameRate: { ideal: 20 }, facingMode: 'user' } })
      .catch(() => { throw new Error('Camera permission was blocked'); });
    this.videoTrack = s.getVideoTracks()[0];
    this.local.getVideoTracks().forEach((t) => this.local.removeTrack(t));
    this.local.addTrack(this.videoTrack);
    this.replace('video', this.videoTrack);
    this.cam = true;
    this.pushState();
  }
  disableCam() {
    // Stop the track so the camera light goes off.
    this.videoTrack?.stop();
    if (this.videoTrack) this.local.removeTrack(this.videoTrack);
    this.videoTrack = null;
    this.replace('video', null);
    this.cam = false;
    this.pushState();
  }
  setPeerMuted(userId: string, muted: boolean) {
    const p = this.peers.get(userId); if (p) { p.mutedByMe = muted; this.onChange(); }
  }

  private pushState() {
    if (this.joined) this.t.emit('rtc:state', { mic: this.mic, cam: this.cam }).catch(() => undefined);
    this.onChange();
  }

  private replace(kind: 'audio' | 'video', track: MediaStreamTrack | null) {
    for (const pc of this.pcs.values()) {
      const tr = pc.getTransceivers().find((x) => x.receiver.track?.kind === kind);
      tr?.sender.replaceTrack(track).catch(() => undefined);
    }
  }

  private addPeer(userId: string, name: string, mic: boolean, cam: boolean) {
    if (this.pcs.has(userId)) this.dropPeer(userId);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const stream = new MediaStream();
    const peer: Peer = { userId, name, mic, cam, stream, mutedByMe: this.peers.get(userId)?.mutedByMe ?? false, state: 'new' };
    this.peers.set(userId, peer);
    this.pcs.set(userId, pc);
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(userId, { kind: 'candidate', candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
      this.onChange();
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState;
      if (pc.connectionState === 'failed') pc.restartIce?.();
      this.onChange();
    };
  }

  private dropPeer(userId: string) {
    this.pcs.get(userId)?.close();
    this.pcs.delete(userId);
    this.peers.delete(userId);
    this.pendingIce.delete(userId);
  }

  private attachLocal(pc: RTCPeerConnection) {
    for (const tr of pc.getTransceivers()) {
      tr.direction = 'sendrecv';
      const kind = tr.receiver.track?.kind;
      if (kind === 'audio' && this.audioTrack) tr.sender.replaceTrack(this.audioTrack).catch(() => undefined);
      if (kind === 'video' && this.videoTrack) tr.sender.replaceTrack(this.videoTrack).catch(() => undefined);
    }
  }

  private async call(userId: string) {
    const pc = this.pcs.get(userId); if (!pc) return;
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    this.attachLocal(pc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.signal(userId, { kind: 'offer', sdp: offer.sdp });
  }

  private async onSignal(from: string, data: any) {
    let pc = this.pcs.get(from);
    if (!pc && data.kind === 'offer') { this.addPeer(from, this.peers.get(from)?.name ?? '', false, false); pc = this.pcs.get(from); }
    if (!pc) return;
    try {
      if (data.kind === 'offer') {
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        this.attachLocal(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.signal(from, { kind: 'answer', sdp: answer.sdp });
        await this.flushIce(from, pc);
      } else if (data.kind === 'answer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        await this.flushIce(from, pc);
      } else if (data.kind === 'candidate') {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => undefined);
        else { const q = this.pendingIce.get(from) ?? []; q.push(data.candidate); this.pendingIce.set(from, q); }
      }
    } catch (e) { console.warn('rtc signal failed', e); }
  }

  private async flushIce(from: string, pc: RTCPeerConnection) {
    for (const c of this.pendingIce.get(from) ?? []) await pc.addIceCandidate(c).catch(() => undefined);
    this.pendingIce.delete(from);
  }

  private signal(to: string, data: unknown) { this.t.emit('rtc:signal', { to, data }).catch(() => undefined); }
}
