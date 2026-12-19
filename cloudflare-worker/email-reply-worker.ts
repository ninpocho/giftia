/**
 * Cloudflare Email Routing Worker -> giftia `/api/email/inbound`
 *
 * Environment secrets to configure in Cloudflare Workers:
 *   - GIFTIA_INBOUND_URL: https://giftia.yourdomain.com/api/email/inbound
 *   - EMAIL_INBOUND_SECRET: shared HMAC-SHA256 secret matching giftia's EMAIL_INBOUND_SECRET
 */

interface EmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  setReject(reason: string): void;
}

interface Env {
  GIFTIA_INBOUND_URL: string;
  EMAIL_INBOUND_SECRET: string;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function extractPlainText(rawEmail: string): string {
  const splitIdx = rawEmail.search(/\r?\n\r?\n/);
  if (splitIdx === -1) return rawEmail;
  return rawEmail.slice(splitIdx).trim();
}

export default {
  async email(message: EmailMessage, env: Env): Promise<void> {
    const authResults = message.headers.get('authentication-results') ?? '';
    const dkimVerified = /\bdkim=pass\b/i.test(authResults);
    const spfVerified = /\bspf=pass\b/i.test(authResults);

    if (!dkimVerified || !spfVerified) {
      message.setReject('DKIM/SPF verification required');
      return;
    }

    const rawText = await new Response(message.raw).text();
    const payload = JSON.stringify({
      messageId: message.headers.get('message-id') ?? `cf-${crypto.randomUUID()}`,
      from: message.from,
      to: message.to,
      subject: message.headers.get('subject') ?? '',
      text: extractPlainText(rawText),
      dkimVerified,
      spfVerified,
      receivedAt: new Date().toISOString(),
    });

    const sig = await hmacSha256Hex(env.EMAIL_INBOUND_SECRET, payload);
    const res = await fetch(env.GIFTIA_INBOUND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Giftia-Signature': `sha256=${sig}`,
      },
      body: payload,
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`giftia inbound rejected (${res.status}): ${errText}`);
    }
  },
};
