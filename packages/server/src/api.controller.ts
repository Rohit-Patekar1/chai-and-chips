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

  @Get('rtc-config')
  async rtc(@Headers('authorization') h: string) {
    this.auth.fromHeader(h);
    const iceServers: any[] = [{ urls: config.stunUrls }];
    if (config.turnUrls.length) iceServers.push({ urls: config.turnUrls, username: config.turnUsername, credential: config.turnCredential });
    if (config.cfTurnKeyId && config.cfTurnApiToken) {
      // Credentials last 24h; reuse them for 6h to keep API calls low.
      if (!this.turnCache || Date.now() - this.turnCache.at > 6 * 3600 * 1000) {
        try {
          const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.cfTurnKeyId)}/credentials/generate-ice-servers`, {
            method: 'POST', headers: { authorization: `Bearer ${config.cfTurnApiToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ ttl: 86400 }), signal: AbortSignal.timeout(5000),
          });
          if (r.ok) this.turnCache = { at: Date.now(), servers: (await r.json()).iceServers ?? [] };
        } catch { /* fall back to STUN only */ }
      }
      if (this.turnCache) return { iceServers: this.turnCache.servers };
    }
    return { iceServers };
  }
}
