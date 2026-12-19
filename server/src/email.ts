import crypto from 'node:crypto';
import { ApprovalActionType } from 'yezelhlev';

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
}

export interface EmailSendResult {
  provider: 'resend' | 'console-mock';
  messageId: string;
}

export interface EmailAdapter {
  send(email: OutboundEmail): Promise<EmailSendResult>;
}

/** Resend HTTPS API (port 443, bypasses VPS port-25 blocks). */
export class ResendEmailAdapter implements EmailAdapter {
  constructor(
    private readonly apiKey: string,
    private readonly fromAddress: string,
  ) {}

  async send(email: OutboundEmail): Promise<EmailSendResult> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.fromAddress,
        to: [email.to],
        subject: email.subject,
        text: email.text,
        html: email.html,
        reply_to: email.replyTo,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Resend API error (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as { id?: string };
    return { provider: 'resend', messageId: data.id ?? crypto.randomUUID() };
  }
}

/** Local dev & test email adapter: logs structured output without network calls. */
export class ConsoleMockEmailAdapter implements EmailAdapter {
  public readonly sent: OutboundEmail[] = [];

  async send(email: OutboundEmail): Promise<EmailSendResult> {
    this.sent.push(email);
    const id = `mock-${crypto.randomUUID()}`;
    console.log(`[giftia:email:mock] id=${id} to=${email.to} subject="${email.subject}"`);
    return { provider: 'console-mock', messageId: id };
  }
}

export function createEmailAdapterFromEnv(): EmailAdapter {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim() || 'giftia@ninpocho.local';
  if (apiKey) {
    return new ResendEmailAdapter(apiKey, from);
  }
  return new ConsoleMockEmailAdapter();
}

export interface DigestJsonShape {
  digestId: string;
  callbacksExpireAt?: string;
  items?: Array<{
    triageId: string;
    title: string;
    summary: string;
    status?: string;
  }>;
  emailCallbacks?: Array<{
    replyCode: string;
    triageId: string;
    allowedActions?: string[];
  }>;
}

export function renderDigestEmail(
  digest: DigestJsonShape,
  to: string,
  replyDomain?: string,
): OutboundEmail {
  const callbacksByTriage = new Map(
    (digest.emailCallbacks ?? []).map((cb) => [cb.triageId, cb]),
  );
  const items = digest.items ?? [];
  const shortDigest = digest.digestId.slice(0, 8);
  const subject = `[ninpocho] Daily Digest (${items.length} pending) [Digest: ${digest.digestId}]`;

  const textLines: string[] = [
    `ninpocho Daily Approval Digest (${shortDigest})`,
    `Digest-ID: ${digest.digestId}`,
    `Callbacks expire at: ${digest.callbacksExpireAt ?? '72h'}`,
    '',
    'Reply to this email with one command per line, e.g.:',
    '  R001 APPROVE_COMMIT LGTM ship draft PR',
    '  R002 REJECT Needs edge-case tests',
    '  R003 ARCHIVE',
    '',
    '--- Pending Items ---',
  ];

  const htmlCards: string[] = [];
  for (const item of items) {
    const cb = callbacksByTriage.get(item.triageId);
    const code = cb?.replyCode ?? '----';
    textLines.push(`[${code}] ${item.title}`);
    textLines.push(`  ${item.summary}`);
    textLines.push('');

    htmlCards.push(
      `<div style="border:1px solid #27272a;border-radius:8px;padding:12px;margin:10px 0;background:#18181b;color:#f4f4f5;">` +
        `<div style="font-family:monospace;color:#38bdf8;font-weight:700;">[${escapeHtml(code)}] ${escapeHtml(item.title)}</div>` +
        `<p style="margin:6px 0 0;color:#d4d4d8;font-size:13px;">${escapeHtml(item.summary)}</p>` +
        `</div>`,
    );
  }

  if (items.length === 0) {
    textLines.push('(No items pending review.)');
    htmlCards.push('<p style="color:#a1a1aa;">No items pending review.</p>');
  }

  const html =
    `<div style="font-family:system-ui,sans-serif;max-width:640px;margin:0 auto;padding:16px;background:#09090b;color:#f4f4f5;">` +
    `<h2 style="margin:0 0 8px;">ninpocho Daily Digest</h2>` +
    `<p style="color:#a1a1aa;font-size:12px;margin:0 0 12px;">Digest-ID: <code>${escapeHtml(digest.digestId)}</code> · Expires: ${escapeHtml(digest.callbacksExpireAt ?? '72h')}</p>` +
    `<p style="font-size:13px;color:#d4d4d8;">Reply with commands like <code>R001 APPROVE_COMMIT</code>, <code>R002 ARCHIVE</code>, or <code>R003 REJECT note</code>.</p>` +
    htmlCards.join('') +
    `</div>`;

  const replyTo = replyDomain ? `reply+${digest.digestId}@${replyDomain}` : undefined;
  return {
    to,
    subject,
    text: textLines.join('\n'),
    html,
    replyTo,
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface ParsedReplyCommand {
  replyCode: string;
  action: ApprovalActionType;
  note?: string;
}

const REPLY_ACTION_ALIASES: Record<string, ApprovalActionType> = {
  APPROVE_COMMIT: ApprovalActionType.APPROVE_COMMIT,
  APPROVE: ApprovalActionType.APPROVE_COMMIT,
  COMMIT: ApprovalActionType.APPROVE_COMMIT,
  SHIP: ApprovalActionType.APPROVE_COMMIT,
  APPROVE_DEEP_DIVE: ApprovalActionType.APPROVE_DEEP_DIVE,
  DEEP_DIVE: ApprovalActionType.APPROVE_DEEP_DIVE,
  ARCHIVE: ApprovalActionType.ARCHIVE,
  DISMISS: ApprovalActionType.DISMISS_NOISE,
  DISMISS_NOISE: ApprovalActionType.DISMISS_NOISE,
  REJECT: ApprovalActionType.REJECT,
};

/**
 * Parse reply commands from an inbound email body while stripping quoted threads & signatures.
 * Supported syntax per line: `R001 APPROVE_COMMIT [optional note]`
 */
export function parseEmailReplyCommands(rawBody: string): ParsedReplyCommand[] {
  const seen = new Set<string>();
  const commands: ParsedReplyCommand[] = [];

  for (const rawLine of rawBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Stop at standard email quote / signature boundaries
    if (
      line === '--' ||
      /^-{3,}\s*original message\s*-{3,}$/i.test(line) ||
      /^on .+ wrote:$/i.test(line) ||
      /^在 .+ 写道[：:]$/i.test(line)
    ) {
      break;
    }
    if (line.startsWith('>')) continue;

    const match = /^([A-Z0-9]{4,16})\s+([A-Z_]+)(?:\s+(.+))?$/i.exec(line);
    if (!match) continue;

    const replyCode = match[1].toUpperCase();
    const actionKey = match[2].toUpperCase();
    const action = REPLY_ACTION_ALIASES[actionKey];
    if (!action || seen.has(replyCode)) continue;

    seen.add(replyCode);
    const note = match[3]?.trim();
    commands.push({
      replyCode,
      action,
      note: note ? note.slice(0, 1024) : undefined,
    });
  }

  return commands;
}

export interface InboundEmailPayload {
  messageId: string;
  from: string;
  to?: string;
  subject?: string;
  text: string;
  digestId?: string;
  dkimVerified: boolean;
  spfVerified: boolean;
  receivedAt?: string;
}

export interface InboundAuthConfig {
  hmacSecret: string;
  ownerAllowlist: string[];
}

export interface VerifiedInboundEmail {
  messageId: string;
  senderAddress: string;
  digestId: string;
  commands: ParsedReplyCommand[];
  receivedAt: Date;
}

export class InboundSecurityError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

export function computeInboundHmac(rawBody: string, secret: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

export function verifyHmacSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = Buffer.from(computeInboundHmac(rawBody, secret), 'utf8');
  const actual = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function normalizeEmailAddress(raw: string): string {
  const angle = /<([^>]+)>/.exec(raw);
  return (angle ? angle[1] : raw).trim().toLowerCase();
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function extractDigestId(payload: InboundEmailPayload): string | null {
  if (payload.digestId && UUID_RE.test(payload.digestId)) {
    return UUID_RE.exec(payload.digestId)![0].toLowerCase();
  }
  for (const field of [payload.to, payload.subject, payload.text]) {
    if (!field) continue;
    const plusMatch = /reply\+([0-9a-f-]{36})@/i.exec(field);
    if (plusMatch && UUID_RE.test(plusMatch[1])) return plusMatch[1].toLowerCase();
    const tagMatch = /Digest(?:-ID)?:\s*([0-9a-f-]{36})/i.exec(field);
    if (tagMatch && UUID_RE.test(tagMatch[1])) return tagMatch[1].toLowerCase();
  }
  return null;
}

/** Fail-closed security verification for inbound email replies before calling ordo.RouteEmailReply. */
export function verifyAndParseInboundEmail(
  rawBody: string,
  signatureHeader: string | undefined,
  cfg: InboundAuthConfig,
): VerifiedInboundEmail {
  if (!verifyHmacSignature(rawBody, signatureHeader, cfg.hmacSecret)) {
    throw new InboundSecurityError(401, 'invalid or missing X-Giftia-Signature HMAC');
  }

  let payload: InboundEmailPayload;
  try {
    payload = JSON.parse(rawBody) as InboundEmailPayload;
  } catch {
    throw new InboundSecurityError(400, 'invalid JSON payload');
  }

  if (!payload.dkimVerified || !payload.spfVerified) {
    throw new InboundSecurityError(403, 'DKIM and SPF must both pass before routing replies');
  }

  const senderAddress = normalizeEmailAddress(payload.from ?? '');
  const allowlist = new Set(cfg.ownerAllowlist.map((e) => normalizeEmailAddress(e)).filter(Boolean));
  if (!senderAddress || !allowlist.has(senderAddress)) {
    throw new InboundSecurityError(403, `sender '${senderAddress}' is not in owner allowlist`);
  }

  const messageId = payload.messageId?.trim();
  if (!messageId) {
    throw new InboundSecurityError(400, 'Message-ID is required for replay idempotency');
  }

  const digestId = extractDigestId(payload);
  if (!digestId) {
    throw new InboundSecurityError(400, 'could not locate Digest-ID in email headers or body');
  }

  const commands = parseEmailReplyCommands(payload.text ?? '');
  if (commands.length === 0) {
    throw new InboundSecurityError(400, 'no valid reply commands found in email body');
  }

  const receivedAt = payload.receivedAt ? new Date(payload.receivedAt) : new Date();
  return {
    messageId,
    senderAddress,
    digestId,
    commands,
    receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt,
  };
}
