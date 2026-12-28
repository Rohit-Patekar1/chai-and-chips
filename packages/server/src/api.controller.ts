import { Body, Controller, Get, Headers, Post, HttpCode, Query, BadRequestException } from '@nestjs/common';
import { AuthService } from './auth/auth.service';
import { StoreService } from './db/store.service';
import { TablesService } from './game/tables.service';
import { config } from './config';

@Controller('api')
export class ApiController {
  constructor(private readonly auth: AuthService, private readonly store: StoreService, private readonly tables: TablesService) {}

  @Post('auth/register')
  register(@Body() b: any) { return this.auth.register(b?.username, b?.password, b?.avatar); }

  @Post('auth/login') @HttpCode(200)
  login(@Body() b: any) { return this.auth.login(b?.username, b?.password); }

  @Get('me')
  async me(@Headers('authorization') h: string) {
    const u = this.auth.fromHeader(h);
    const chips = await this.store.wallet(u.id);
    // The last table you sat at, if it is still open: one tap takes you back.
    const lastTable = this.tables.tableInfo(await this.store.lastTable(u.id));
    return { user: u, chips, seat: this.tables.seatOf(u.id), lastTable };
  }

  @Post('bonus') @HttpCode(200)
  async bonus(@Headers('authorization') h: string) {
    const u = this.auth.fromHeader(h);
    return this.store.claimBonus(u.id, config.dailyBonus, config.brokeThreshold);
  }

  @Get('stats')
  async stats(@Headers('authorization') h: string) { return this.store.stats(this.auth.fromHeader(h).id); }

  @Get('history')
  async history(@Headers('authorization') h: string) { return this.store.history(this.auth.fromHeader(h).id); }

  @Get('leaderboard')
  async leaderboard(@Headers('authorization') h: string, @Query('period') period?: string, @Query('scope') scope?: string) {
    const friendsOf = scope === 'friends' ? this.auth.fromHeader(h).id : null;
    const p = period === 'week' ? 'week' : 'all';
    const rows = await this.store.leaderboard({ period: p, friendsOf });
    // Old clients expect a bare list for all-time chips.
    if (!period) return rows;
    return { period: p, since: p === 'week' ? await this.store.weekStart() : null, rows };
  }

  // ---------- friends ----------

  @Get('friends')
  async friends(@Headers('authorization') h: string) {
    const u = this.auth.fromHeader(h);
    const lists = await this.store.friendLists(u.id);
    const friends = lists.friends.map((f) => {
      const seat = this.tables.seatOf(f.userId);
      const table = seat ? this.tables.tableInfo(seat.tableId) : null;
      // Where a friend sits at a private table stays private; they can invite you.
      return { ...f, online: this.tables.isOnline(f.userId), table: table && !table.isPrivate ? table : null, atPrivateTable: !!table?.isPrivate };
    }).sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
    return { friends, incoming: lists.incoming, outgoing: lists.outgoing };
  }

  @Post('friends/request') @HttpCode(200)
  async requestFriend(@Headers('authorization') h: string, @Body() b: any) {
    const u = this.auth.fromHeader(h);
    const other = typeof b?.username === 'string' ? await this.store.userByName(b.username)
      : b?.userId ? { id: String(b.userId) } : null;
    if (!other) throw new BadRequestException('No player with that name');
    const result = await this.store.requestFriend(u.id, other.id).catch((e) => { throw new BadRequestException(e.message); });
    this.tables.notify(other.id, 'friends:changed', { from: u.username, kind: result === 'accepted' ? 'accepted' : 'request' });
    this.tables.notify(u.id, 'friends:changed', {});
    return { result };
  }

  @Post('friends/respond') @HttpCode(200)
  async respondFriend(@Headers('authorization') h: string, @Body() b: any) {
    const u = this.auth.fromHeader(h);
    await this.store.respondFriend(u.id, String(b?.userId ?? ''), !!b?.accept).catch((e) => { throw new BadRequestException(e.message); });
    if (b?.accept) this.tables.notify(String(b.userId), 'friends:changed', { from: u.username, kind: 'accepted' });
    this.tables.notify(u.id, 'friends:changed', {});
    return { ok: true };
  }

  @Post('friends/remove') @HttpCode(200)
  async removeFriend(@Headers('authorization') h: string, @Body() b: any) {
    const u = this.auth.fromHeader(h);
    await this.store.removeFriend(u.id, String(b?.userId ?? ''));
    this.tables.notify(String(b?.userId ?? ''), 'friends:changed', {});
    return { ok: true };
  }

  @Get('recent-players')
  async recent(@Headers('authorization') h: string) {
    const u = this.auth.fromHeader(h);
    const [rows, lists] = await Promise.all([this.store.recentPlayers(u.id), this.store.friendLists(u.id)]);
    const status = new Map<string, string>();
    for (const f of lists.friends) status.set(f.userId, 'friend');
    for (const f of lists.outgoing) status.set(f.userId, 'requested');
    for (const f of lists.incoming) status.set(f.userId, 'asked-you');
    return rows.map((r) => ({ ...r, status: status.get(r.userId) ?? 'none', online: this.tables.isOnline(r.userId) }));
  }

  @Get('health')
  health() { return { ok: true, tables: this.tables.count() }; }

  private turnCache: { at: number; servers: any[] } | null = null;

  /**
   * Connection servers for voice and video. STUN is enough on most home Wi-Fi; many mobile networks
   * need a relay (TURN). A relay comes from TURN_URLS, a Cloudflare TURN key or a Metered key, if set.
   */
  @Get('rtc-config')
  async rtc(@Headers('authorization') h: string) {
    this.auth.fromHeader(h);
    const iceServers: any[] = [{ urls: config.stunUrls }];
    if (config.turnUrls.length) iceServers.push({ urls: config.turnUrls, username: config.turnUsername, credential: config.turnCredential });
    if (!this.turnCache || Date.now() - this.turnCache.at > 6 * 3600 * 1000) {
      // Credentials last 24h; reuse them for 6h to keep API calls low.
      const fetched = await this.fetchRelay();
      if (fetched.length) this.turnCache = { at: Date.now(), servers: fetched };
    }
    if (this.turnCache) iceServers.push(...this.turnCache.servers);
    const relay = iceServers.some((s) => [s.urls].flat().some((u: string) => /^turns?:/.test(u)));
    return { iceServers, relay };
  }

  private async fetchRelay(): Promise<any[]> {
    try {
      if (config.cfTurnKeyId && config.cfTurnApiToken) {
        const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.cfTurnKeyId)}/credentials/generate-ice-servers`, {
          method: 'POST', headers: { authorization: `Bearer ${config.cfTurnApiToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ ttl: 86400 }), signal: AbortSignal.timeout(5000),
        });
        if (r.ok) return ((await r.json()).iceServers ?? []).filter((s: any) => [s.urls].flat().some((u: string) => /^turns?:/.test(u)));
      }
      if (config.meteredDomain && config.meteredApiKey) {
        const r = await fetch(`https://${config.meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(config.meteredApiKey)}`, { signal: AbortSignal.timeout(5000) });
        if (r.ok) return ((await r.json()) ?? []).filter((s: any) => [s.urls].flat().some((u: string) => /^turns?:/.test(u)));
      }
    } catch { /* fall back to STUN only */ }
    return [];
  }
}
