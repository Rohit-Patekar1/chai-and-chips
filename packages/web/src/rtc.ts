import type { OnlineTransport } from './transport';
import { api } from './api';

/**
 * Table voice and video. Every person in the call connects directly to every other (a mesh),
 * which suits a card table of up to 9. The game server only passes the connection messages along.
 * Each connection carries one audio and one video slot from the start, so turning the mic or camera
 * on later only swaps a track in, with no renegotiation.
 *
 * In a mesh each person uploads one video per other person, so the video quality we send drops as the
 * call grows, and drops further for a connection that runs short of bandwidth. Voice always comes first.
 * Someone on mobile data can stop receiving video ("data saver"); the others then stop sending it to them.
 */
export interface Peer {
  userId: string;
  name: string;
  mic: boolean;
  cam: boolean;
  /** They want to receive video (false when they use data saver). */
  wantVideo: boolean;
  stream: MediaStream;
  mutedByMe: boolean;
  state: RTCPeerConnectionState | 'new';
  /** The direct connection failed even after retrying; usually a network that needs a relay. */
  failed: boolean;
  /** Our link to them is short of bandwidth, so we send them very low quality video. */
  slow: boolean;
  /** The connection goes through the relay server. */
  relayed: boolean;
}

/** How much video to send to each person, by how many others are in the call. */
export function videoBudget(others: number, slow: boolean): { maxBitrate: number; maxFramerate: number; scale: number } {
  if (slow) return { maxBitrate: 60_000, maxFramerate: 8, scale: 2.5 };
  if (others <= 2) return { maxBitrate: 350_000, maxFramerate: 20, scale: 1 };
  if (others <= 4) return { maxBitrate: 220_000, maxFramerate: 15, scale: 1.25 };
  if (others <= 6) return { maxBitrate: 150_000, maxFramerate: 12, scale: 1.5 };
  return { maxBitrate: 110_000, maxFramerate: 10, scale: 2 };
}

/** The browser says the person is saving data or on a slow mobile connection. */
export function prefersDataSaver(): boolean {
  const c = (navigator as any).connection;
  return !!c && (c.saveData === true || ['slow-2g', '2g', '3g'].includes(c.effectiveType));
}

interface JoinReply { you?: string; peers: { userId: string; name: string; mic: boolean; cam: boolean; wantVideo?: boolean }[] }

export class TableCall {
  peers = new Map<string, Peer>();
  local: MediaStream = new MediaStream();
  mic = false;
  cam = false;
  joined = false;
  error = '';
  /** Receive other people's video. Off saves mobile data; voice keeps working. */
  wantVideo = !prefersDataSaver();
  /** The server has a relay (TURN) for networks that block direct connections. */
  relayAvailable = false;
  private selfId = '';
  private restarts = new Map<string, number>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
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
    try {
      const cfg = await api<{ iceServers: RTCIceServer[]; relay?: boolean }>('rtc-config');
      if (cfg.iceServers?.length) this.ice = cfg.iceServers;
      this.relayAvailable = !!cfg.relay;
    } catch { /* keep STUN */ }
    if (opts.mic) await this.enableMic().catch((e) => { this.error = e.message; });
    if (opts.cam) await this.enableCam().catch((e) => { this.error = e.message; });
    this.offs.push(
      this.t.on('rtc:peer-joined', (p) => { this.addPeer(p.userId, p.name, p.mic, p.cam, p.wantVideo !== false); this.tune(); this.onChange(); }),
      this.t.on('rtc:peer-left', (p) => { this.dropPeer(p.userId); this.tune(); this.onChange(); }),
      this.t.on('rtc:peer-state', (p) => {
        const x = this.peers.get(p.userId);
        if (x) { x.mic = p.mic; x.cam = p.cam; if (typeof p.wantVideo === 'boolean') x.wantVideo = p.wantVideo; this.tune(); this.onChange(); }
      }),
      this.t.on('rtc:signal', (m) => this.onSignal(m.from, m.data)),
      this.t.on('rtc:kicked', () => { this.leave(); this.error = 'You joined the call from another tab'; this.onChange(); }),
      this.t.on('reconnected', () => { if (this.joined) this.rejoin(); }),
    );
    const r = await this.t.emit<JoinReply>('rtc:join', { tableId: this.tableId, mic: this.mic, cam: this.cam, wantVideo: this.wantVideo });
    this.joined = true;
    this.selfId = r.you ?? '';
    // The newcomer calls everyone already in the room.
    for (const p of r.peers) { this.addPeer(p.userId, p.name, p.mic, p.cam, p.wantVideo !== false); this.call(p.userId); }
    this.statsTimer = setInterval(() => this.checkLinks(), 4000);
    this.onChange();
  }

  /** Turn incoming video on or off (data saver). */
  setWantVideo(on: boolean) {
    this.wantVideo = on;
    this.pushState();
  }

  private async rejoin() {
    for (const id of [...this.peers.keys()]) this.dropPeer(id);
    try {
      const r = await this.t.emit<JoinReply>('rtc:join', { tableId: this.tableId, mic: this.mic, cam: this.cam, wantVideo: this.wantVideo });
      this.selfId = r.you ?? this.selfId;
      for (const p of r.peers) { this.addPeer(p.userId, p.name, p.mic, p.cam, p.wantVideo !== false); this.call(p.userId); }
    } catch { /* will retry on next reconnect */ }
    this.onChange();
  }

  leave() {
    if (this.joined) this.t.emit('rtc:leave').catch(() => undefined);
    this.joined = false;
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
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
    if (this.joined) this.t.emit('rtc:state', { mic: this.mic, cam: this.cam, wantVideo: this.wantVideo }).catch(() => undefined);
    this.onChange();
  }

  private replace(kind: 'audio' | 'video', track: MediaStreamTrack | null) {
    if (kind === 'video') { this.tune(); return; }
    for (const pc of this.pcs.values()) {
      const tr = pc.getTransceivers().find((x) => x.receiver.track?.kind === kind);
      tr?.sender.replaceTrack(track).catch(() => undefined);
    }
  }

  /** The video we send to one person: none if they saved data, otherwise sized for the call. */
  private videoFor(peer: Peer | undefined) { return peer && peer.wantVideo ? this.videoTrack : null; }

  /** Set what each person gets from us: the camera track (or none) and how much bandwidth it may use. */
  private tune() {
    const others = this.pcs.size;
    for (const [id, pc] of this.pcs) {
      const peer = this.peers.get(id);
      const tr = pc.getTransceivers().find((x) => x.receiver.track?.kind === 'video');
      if (!tr) continue;
      const track = this.videoFor(peer);
      if (tr.sender.track !== track) tr.sender.replaceTrack(track).catch(() => undefined);
      const b = videoBudget(others, !!peer?.slow);
      try {
        const p = tr.sender.getParameters();
        if (!p.encodings?.length) continue; // not negotiated yet; tuned again once connected
        const e = p.encodings[0];
        if (e.maxBitrate === b.maxBitrate && e.maxFramerate === b.maxFramerate && e.scaleResolutionDownBy === b.scale) continue;
        e.maxBitrate = b.maxBitrate; e.maxFramerate = b.maxFramerate; e.scaleResolutionDownBy = b.scale;
        tr.sender.setParameters(p).catch(() => undefined);
      } catch { /* older browsers: keep defaults */ }
    }
  }

  /** Every few seconds: note which links are short of bandwidth or go through the relay. */
  private async checkLinks() {
    let changed = false;
    for (const [id, pc] of this.pcs) {
      const peer = this.peers.get(id);
      if (!peer || pc.connectionState !== 'connected') continue;
      try {
        const stats = await pc.getStats();
        let available = Infinity; let relayed = false; let limited = false;
        stats.forEach((r: any) => {
          if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
            if (typeof r.availableOutgoingBitrate === 'number') available = r.availableOutgoingBitrate;
            const local = stats.get(r.localCandidateId) as any;
            relayed = local?.candidateType === 'relay';
          }
          if (r.type === 'outbound-rtp' && r.kind === 'video' && r.qualityLimitationReason === 'bandwidth') limited = true;
        });
        // Below about 150 kbps there is room for voice and only a trickle of video.
        const slow = available < 150_000 || (limited && available < 300_000);
        const recovered = available > 400_000;
        if (slow && !peer.slow) { peer.slow = true; changed = true; }
        else if (peer.slow && recovered) { peer.slow = false; changed = true; }
        if (peer.relayed !== relayed) { peer.relayed = relayed; changed = true; }
      } catch { /* closed meanwhile */ }
    }
    if (changed) { this.tune(); this.onChange(); }
  }

  private addPeer(userId: string, name: string, mic: boolean, cam: boolean, wantVideo = true) {
    const mutedByMe = this.peers.get(userId)?.mutedByMe ?? false;
    if (this.pcs.has(userId)) this.dropPeer(userId);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const stream = new MediaStream();
    const peer: Peer = { userId, name, mic, cam, wantVideo, stream, mutedByMe, state: 'new', failed: false, slow: false, relayed: false };
    this.peers.set(userId, peer);
    this.pcs.set(userId, pc);
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(userId, { kind: 'candidate', candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
      this.onChange();
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState;
      if (pc.connectionState === 'connected') { peer.failed = false; this.restarts.delete(userId); this.tune(); }
      if (pc.connectionState === 'failed') this.retry(userId, pc, peer);
      this.onChange();
    };
  }

  /**
   * Try the connection again with fresh network routes. Only one side starts the retry, so the two
   * never talk over each other. After two tries we stop and show that the link could not be made.
   */
  private async retry(userId: string, pc: RTCPeerConnection, peer: Peer) {
    const n = (this.restarts.get(userId) ?? 0) + 1;
    this.restarts.set(userId, n);
    if (n > 2) { peer.failed = true; this.onChange(); return; }
    if (!this.selfId || this.selfId > userId) return; // the other side starts it
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      this.signal(userId, { kind: 'offer', sdp: offer.sdp });
    } catch { peer.failed = true; this.onChange(); }
  }

  private dropPeer(userId: string) {
    this.pcs.get(userId)?.close();
    this.pcs.delete(userId);
    this.peers.delete(userId);
    this.pendingIce.delete(userId);
    this.restarts.delete(userId);
  }

  private attachLocal(pc: RTCPeerConnection) {
    for (const tr of pc.getTransceivers()) {
      tr.direction = 'sendrecv';
      const kind = tr.receiver.track?.kind;
      if (kind === 'audio' && this.audioTrack) tr.sender.replaceTrack(this.audioTrack).catch(() => undefined);
    }
    this.tune();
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
    // A retry offer arrives on a connection that already exists; answering it is all that is needed.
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
