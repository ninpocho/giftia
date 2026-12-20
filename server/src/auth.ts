import crypto from 'node:crypto';
import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

export const SESSION_COOKIE_NAME = 'giftia_session';

export interface GiftiaSecurityConfig {
  devMode: boolean;
  ordoToken: string;
  adminToken: string;
  emailInboundSecret: string;
  ownerAllowlist: string[];
}

export function loadSecurityConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): GiftiaSecurityConfig {
  const devMode = /^(1|true|yes)$/i.test((env.GIFTIA_DEV_MODE ?? '').trim());

  const requireSecret = (key: string, devFallback: string): string => {
    const val = env[key]?.trim();
    if (val) return val;
    if (devMode) {
      console.warn(`[giftia:warn] GIFTIA_DEV_MODE=1: using insecure dev fallback for ${key}`);
      return devFallback;
    }
    throw new Error(
      `Missing required secret ${key} (fail-closed). Set ${key} or explicitly enable GIFTIA_DEV_MODE=1 for local dev.`,
    );
  };

  const ordoToken = requireSecret('ORDO_TOKEN', 'dev-giftia-token');
  const adminToken = requireSecret('GIFTIA_ADMIN_TOKEN', 'dev-giftia-admin-token');
  const emailInboundSecret = requireSecret('EMAIL_INBOUND_SECRET', 'dev-email-hmac-secret');

  const rawAllowlist = env.OWNER_EMAIL_ALLOWLIST?.trim();
  const ownerAllowlist = rawAllowlist
    ? rawAllowlist
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : devMode
      ? ['owner@ninpocho.local']
      : [];

  return {
    devMode,
    ordoToken,
    adminToken,
    emailInboundSecret,
    ownerAllowlist,
  };
}

export function deriveSessionCookieValue(adminToken: string): string {
  return crypto
    .createHmac('sha256', adminToken)
    .update('giftia-owner-session-v1', 'utf8')
    .digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function verifyOwnerToken(candidate: string | undefined, adminToken: string): boolean {
  if (!candidate) return false;
  return timingSafeEqualStr(candidate.trim(), adminToken);
}

export function isOwnerAuthenticated(c: Context, adminToken: string): boolean {
  const authHeader = c.req.header('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (timingSafeEqualStr(bearer, adminToken)) return true;
  }
  const cookieVal = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieVal) {
    const expected = deriveSessionCookieValue(adminToken);
    if (timingSafeEqualStr(cookieVal, expected)) return true;
  }
  return false;
}

export function setOwnerSessionCookie(c: Context, adminToken: string): void {
  const isHttps = c.req.url.startsWith('https://') || c.req.header('x-forwarded-proto') === 'https';
  setCookie(c, SESSION_COOKIE_NAME, deriveSessionCookieValue(adminToken), {
    httpOnly: true,
    sameSite: 'Strict',
    secure: isHttps,
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
}

export function clearOwnerSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
}

/**
 * Protects all `/api/*` management & SSE endpoints while leaving:
 * - `/api/auth/*` open for login/status checks
 * - `/api/email/inbound` independently protected by HMAC-SHA256 + DKIM/SPF + owner allowlist
 */
export function requireOwnerMiddleware(adminToken: string) {
  return async (c: Context, next: Next) => {
    const reqPath = c.req.path;
    if (
      reqPath === '/api/email/inbound' ||
      reqPath === '/api/auth/login' ||
      reqPath === '/api/auth/logout' ||
      reqPath === '/api/auth/status'
    ) {
      return next();
    }
    if (!isOwnerAuthenticated(c, adminToken)) {
      return c.json({ error: 'unauthorized: owner login or Bearer token required' }, 401);
    }
    return next();
  };
}
