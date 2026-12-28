import { randomBytes } from 'crypto';

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  jwtSecret = randomBytes(32).toString('hex');
  // Logins will not survive a restart without a fixed secret.
  console.warn('[config] JWT_SECRET is not set; using a random secret for this run. Set JWT_SECRET in production.');
}

/** Every setting has a fallback so the app runs with no env at all. */
export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/cardgame',
  databaseSsl: bool(process.env.DATABASE_SSL, false),
  jwtSecret,
  jwtTtl: process.env.JWT_TTL || '30d',
  startingChips: num(process.env.STARTING_CHIPS, 50000),
  dailyBonus: num(process.env.DAILY_BONUS, 10000),
  /** A player whose wallet and seat together fall below this can take the bonus straight away. */
  brokeThreshold: num(process.env.BROKE_THRESHOLD, 2000),
  turnSeconds: num(process.env.TURN_SECONDS, 20),
  sideShowSeconds: num(process.env.SIDESHOW_SECONDS, 12),
  betweenHandsMs: num(process.env.BETWEEN_HANDS_MS, 4000),
  disconnectGraceMs: num(process.env.DISCONNECT_GRACE_MS, 90000),
  botThinkMinMs: num(process.env.BOT_THINK_MIN_MS, 900),
  botThinkMaxMs: num(process.env.BOT_THINK_MAX_MS, 2600),
  botsEnabled: bool(process.env.BOTS_ENABLED, true),
  webDist: process.env.WEB_DIST || '',
  /** WebRTC: STUN is free; TURN (relay) is needed behind strict networks and usually costs money. */
  stunUrls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302').split(',').filter(Boolean),
  turnUrls: (process.env.TURN_URLS || '').split(',').filter(Boolean),
  turnUsername: process.env.TURN_USERNAME || '',
  turnCredential: process.env.TURN_CREDENTIAL || '',
  /** Optional Cloudflare TURN key: short-lived relay credentials are fetched per request. */
  cfTurnKeyId: clean(process.env.CF_TURN_KEY_ID),
  cfTurnApiToken: clean(process.env.CF_TURN_API_TOKEN),
  /** Metered.ca TURN: the app domain (like yourapp.metered.live) and its API key. */
  meteredDomain: (process.env.METERED_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
  meteredApiKey: process.env.METERED_API_KEY || '',
};

export type AppConfig = typeof config;

/** A pasted secret can carry spaces, a newline or quotes; drop them. */
function clean(v: string | undefined) { return (v ?? '').trim().replace(/^['"]|['"]$/g, '').trim(); }
