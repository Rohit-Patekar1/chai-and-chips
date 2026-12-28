import {
  WebSocketGateway, WebSocketServer, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, MessageBody, ConnectedSocket, OnGatewayInit,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { AuthService, AuthUser } from '../auth/auth.service';
import { TablesService } from './tables.service';
import { TableError } from './table';
import { GameError, StoreService } from '../db/store.service';

/** wantVideo false: this person saves data and receives no video, so the others stop sending it to them. */
interface RtcMember { userId: string; name: string; socketId: string; mic: boolean; cam: boolean; wantVideo: boolean }

/** Wraps a handler so the client gets { ok } or { error } back through the socket.io acknowledgement. */
async function ack(fn: () => unknown) {
  try { const data = await fn(); return { ok: true, data }; }
  catch (e: any) {
    const known = e instanceof TableError || e instanceof GameError || e?.status;
    return { ok: false, error: known ? e.message : 'Something went wrong, please try again' };
  }
}

@WebSocketGateway({ cors: { origin: true, credentials: true }, pingInterval: 10000, pingTimeout: 8000 })
export class GameGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private readonly log = new Logger('Gateway');
  /** tableId -> members of that table's voice/video call */
  private rtc = new Map<string, Map<string, RtcMember>>();
  private watching = new Map<string, string>(); // socketId -> tableId
  private lastChat = new Map<string, number>();
  private lastInvite = new Map<string, number>();
  private lastReact = new Map<string, number>();

  constructor(private readonly auth: AuthService, private readonly tables: TablesService, private readonly store: StoreService) {}

  afterInit(server: Server) { this.tables.attach(server); }

  private user(s: Socket): AuthUser { return s.data.user; }

  /** Game messages wait until the tables are back after a restart. */
  private async ack(fn: () => unknown) { await this.tables.whenReady(); return ack(fn); }

  async handleConnection(s: Socket) {
    try {
      s.data.user = this.auth.verify(s.handshake.auth?.token);
    } catch {
      s.emit('auth:error', { error: 'Please sign in again' });
      s.disconnect(true);
      return;
    }
    const u = this.user(s);
    s.join(`user:${u.id}`);
    this.tables.socketOpened(u.id);
    await this.tables.whenReady();
    if (!s.connected) return;
    const seat = this.tables.seatOf(u.id);
    if (seat) {
      // Reconnected: mark connected and send the full table state.
      const t = this.tables.get(seat.tableId);
      await t.connected(u.id, true).catch(() => undefined);
      t.sendTo(u.id);
    }
    this.tables.pushWallet(u.id);
  }

  async handleDisconnect(s: Socket) {
    const u = s.data.user as AuthUser | undefined;
    if (!u) return;
    this.tables.socketClosed(u.id);
    this.leaveRtc(s);
    const watched = this.watching.get(s.id);
    this.watching.delete(s.id);
    const stillOnline = (await this.server.in(`user:${u.id}`).fetchSockets()).length > 0;
    if (stillOnline) return;
    if (watched) { try { this.tables.get(watched).unwatch(u.id); } catch { /* table gone */ } }
    const seat = this.tables.seatOf(u.id);
    if (seat) await this.tables.get(seat.tableId).connected(u.id, false).catch(() => undefined);
  }

  @SubscribeMessage('lobby:subscribe')
  lobby(@ConnectedSocket() s: Socket) {
    return this.ack(() => { s.join('lobby'); return this.tables.lobby(); });
  }

  @SubscribeMessage('table:watch')
  watch(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const t = b?.code ? this.tables.byCode(b.code) : this.tables.get(b?.tableId);
      const prev = this.watching.get(s.id);
      if (prev && prev !== t.s.id) { this.leaveRtc(s); try { this.tables.get(prev).unwatch(this.user(s).id); } catch { /* gone */ } }
      this.watching.set(s.id, t.s.id);
      s.leave('lobby');
      t.watch(this.user(s).id);
      return { tableId: t.s.id };
    });
  }

  @SubscribeMessage('table:unwatch')
  unwatch(@ConnectedSocket() s: Socket) {
    return this.ack(() => {
      const id = this.watching.get(s.id);
      this.leaveRtc(s);
      this.watching.delete(s.id);
      if (id) { try { this.tables.get(id).unwatch(this.user(s).id); } catch { /* gone */ } }
    });
  }

  @SubscribeMessage('table:create')
  create(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const t = this.tables.createPrivate(this.user(s), b);
      return { tableId: t.s.id, code: t.s.code };
    });
  }

  @SubscribeMessage('table:sit')
  sit(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.sit(this.user(s), b?.tableId, b?.seat, b?.buyIn));
  }

  @SubscribeMessage('table:leave')
  leaveTable(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).leave(this.user(s).id));
  }

  @SubscribeMessage('table:sitout')
  sitOut(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).setSittingOut(this.user(s).id, !!b?.out));
  }

  @SubscribeMessage('table:topup')
  topUp(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).topUp(this.user(s).id, Number(b?.amount)));
  }

  @SubscribeMessage('table:autotopup')
  autoTopUp(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).setAutoTopUp(this.user(s).id, !!b?.on));
  }

  @SubscribeMessage('holdem:act')
  holdem(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).holdemAction(this.user(s).id, { type: b?.type, amount: b?.amount }));
  }

  @SubscribeMessage('tp:act')
  tp(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).teenPattiAction(this.user(s).id, { type: b?.type }));
  }

  @SubscribeMessage('tp:see')
  see(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).teenPattiSee(this.user(s).id));
  }

  @SubscribeMessage('tp:sideshow-answer')
  sideShow(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => this.tables.get(b?.tableId).teenPattiSideShowAnswer(this.user(s).id, !!b?.accept));
  }

  @SubscribeMessage('chat:send')
  chat(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const u = this.user(s);
      const last = this.lastChat.get(u.id) ?? 0;
      if (Date.now() - last < 700) throw new TableError('Slow down a little');
      this.lastChat.set(u.id, Date.now());
      return this.tables.get(b?.tableId).chatSay(u.id, u.username, b?.text);
    });
  }

  @SubscribeMessage('table:react')
  react(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const u = this.user(s);
      const last = this.lastReact.get(u.id) ?? 0;
      if (Date.now() - last < 1200) throw new TableError('One moment');
      this.lastReact.set(u.id, Date.now());
      this.tables.get(b?.tableId).react(u.id, u.username, b?.emoji);
    });
  }

  // ---------- friends ----------

  /** Ask a friend to come to the table you have open. They get a banner with a Join button. */
  @SubscribeMessage('friend:invite')
  invite(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(async () => {
      const u = this.user(s);
      const to = String(b?.userId ?? '');
      const tableId = this.watching.get(s.id);
      if (!tableId) throw new TableError('Open a table first');
      const t = this.tables.get(tableId);
      if (!t.canSeeTable(u.id)) throw new TableError('Join the table first');
      if (!(await this.store.areFriends(u.id, to))) throw new TableError('You can only invite friends');
      if (!this.tables.isOnline(to)) throw new TableError('They are offline right now');
      const key = `${u.id}>${to}`; const last = this.lastInvite.get(key) ?? 0;
      if (Date.now() - last < 15000) throw new TableError('Invite sent. Give them a moment');
      this.lastInvite.set(key, Date.now());
      this.tables.notify(to, 'invite', {
        from: { userId: u.id, username: u.username, avatar: u.avatar },
        table: this.tables.tableInfo(tableId), code: t.s.code ?? null, at: Date.now(),
      });
      return { sent: true };
    });
  }

  // ---------- voice and video (WebRTC signalling only; media goes peer to peer) ----------

  @SubscribeMessage('rtc:join')
  rtcJoin(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const u = this.user(s);
      const tableId = this.watching.get(s.id);
      if (!tableId || tableId !== b?.tableId) throw new TableError('Open the table first');
      const t = this.tables.get(tableId);
      if (!t.canSeeTable(u.id)) throw new TableError('Join the table first');
      let room = this.rtc.get(tableId);
      if (!room) { room = new Map(); this.rtc.set(tableId, room); }
      if (room.size >= 9 && !room.has(u.id)) throw new TableError('The call is full (9 people)');
      // One call connection per person: replace an older tab.
      const old = room.get(u.id);
      if (old && old.socketId !== s.id) this.server.to(old.socketId).emit('rtc:kicked', { reason: 'Joined from another tab' });
      const me: RtcMember = { userId: u.id, name: u.username, socketId: s.id, mic: !!b?.mic, cam: !!b?.cam, wantVideo: b?.wantVideo !== false };
      const peers = [...room.values()].filter((m) => m.userId !== u.id).map(({ userId, name, mic, cam, wantVideo }) => ({ userId, name, mic, cam, wantVideo }));
      room.set(u.id, me);
      s.data.rtcTable = tableId;
      for (const m of room.values()) if (m.userId !== u.id) this.server.to(m.socketId).emit('rtc:peer-joined', { userId: u.id, name: u.username, mic: me.mic, cam: me.cam, wantVideo: me.wantVideo });
      return { you: u.id, peers };
    });
  }

  @SubscribeMessage('rtc:signal')
  rtcSignal(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const u = this.user(s);
      const room = this.rtc.get(s.data.rtcTable);
      const from = room?.get(u.id);
      const to = room?.get(String(b?.to));
      if (!from || from.socketId !== s.id || !to) throw new TableError('That person left the call');
      // Only forward the WebRTC payload kinds we expect.
      const data = b?.data;
      if (!data || !['offer', 'answer', 'candidate'].includes(data.kind)) throw new TableError('Bad signal');
      this.server.to(to.socketId).emit('rtc:signal', { from: u.id, data });
    });
  }

  @SubscribeMessage('rtc:state')
  rtcState(@ConnectedSocket() s: Socket, @MessageBody() b: any) {
    return this.ack(() => {
      const u = this.user(s);
      const room = this.rtc.get(s.data.rtcTable);
      const me = room?.get(u.id);
      if (!room || !me || me.socketId !== s.id) return;
      me.mic = !!b?.mic; me.cam = !!b?.cam;
      if (typeof b?.wantVideo === 'boolean') me.wantVideo = b.wantVideo;
      for (const m of room.values()) if (m.userId !== u.id) this.server.to(m.socketId).emit('rtc:peer-state', { userId: u.id, mic: me.mic, cam: me.cam, wantVideo: me.wantVideo });
    });
  }

  @SubscribeMessage('rtc:leave')
  rtcLeave(@ConnectedSocket() s: Socket) { return this.ack(() => this.leaveRtc(s)); }

  private leaveRtc(s: Socket) {
    const tableId = s.data.rtcTable as string | undefined;
    if (!tableId) return;
    s.data.rtcTable = undefined;
    const room = this.rtc.get(tableId);
    const u = s.data.user as AuthUser;
    const me = room?.get(u.id);
    if (!room || !me || me.socketId !== s.id) return;
    room.delete(u.id);
    for (const m of room.values()) this.server.to(m.socketId).emit('rtc:peer-left', { userId: u.id });
    if (!room.size) this.rtc.delete(tableId);
  }
}
