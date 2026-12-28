import { Body, Controller, Get, Headers, Post, HttpCode } from '@nestjs/common';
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
    return { user: u, chips, seat: this.tables.seatOf(u.id) };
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
  leaderboard() { return this.store.leaderboard(); }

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
