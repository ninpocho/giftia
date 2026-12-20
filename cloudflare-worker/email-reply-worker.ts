/**
 * Cloudflare Email Routing Worker -> giftia `/api/email/inbound`
 *
 * Uses `postal-mime` (zero-dependency MIME parser recommended by Cloudflare Email Workers)
 * to decode real multipart/alternative, Base64, and Quoted-Printable replies from Gmail,
 * iOS Mail, Outlook, and QQ Mail.
 *
 * Environment secrets to configure in Cloudflare Workers:
 *   - GIFTIA_INBOUND_URL: https://giftia.yourdomain.com/api/email/inbound
 *   - EMAIL_INBOUND_SECRET: shared HMAC-SHA256 secret matching giftia's EMAIL_INBOUND_SECRET
 */

import PostalMime from 'postal-mime';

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

function stripHtmlTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .trim();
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

    const rawBuf = await new Response(message.raw).arrayBuffer();
    const parsed = await new PostalMime().parse(rawBuf);
    const textBody = parsed.text?.trim() || (parsed.html ? stripHtmlTags(parsed.html) : '');

    const payload = JSON.stringify({
      messageId:
        parsed.messageId || message.headers.get('message-id') || `cf-${crypto.randomUUID()}`,
      from: parsed.from?.address || message.from,
      to: message.to,
      subject: parsed.subject || message.headers.get('subject') || '',
      text: textBody,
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
