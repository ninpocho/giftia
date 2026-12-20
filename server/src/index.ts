import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { create, toJson } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { ConnectError, createClient, type Interceptor } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  ApprovalActionType,
  ApprovalActor,
  CancelMandateResponseSchema,
  CodeTaskSpecSchema,
  CreateMandateResponseSchema,
  EmailReplyCommandSchema,
  ExecutionStage,
  GetFocusAndBudgetResponseSchema,
  GetLatestDigestResponseSchema,
  GetMandateResponseSchema,
  InboxService,
  ListMandateEventsResponseSchema,
  ListMandatesResponseSchema,
  ListRunnersResponseSchema,
  ListTriageInboxResponseSchema,
  MandateArtifactHeaderSchema,
  MandateControlService,
  MandateEventRecordSchema,
  MandateSchema,
  RadarService,
  RoleAssignmentSchema,
  RouteEmailReplyResponseSchema,
  SubmitApprovalActionResponseSchema,
  TrustLevel,
} from 'yezelhlev';
import {
  clearOwnerSessionCookie,
  isOwnerAuthenticated,
  loadSecurityConfigFromEnv,
  requireOwnerMiddleware,
  setOwnerSessionCookie,
  verifyOwnerToken,
} from './auth.js';
import {
  createEmailAdapterFromEnv,
  type DigestJsonShape,
  InboundSecurityError,
  renderDigestEmail,
  verifyAndParseInboundEmail,
} from './email.js';

const PORT = Number(process.env.GIFTIA_PORT ?? 3001);
const ORDO_BASE_URL = process.env.ORDO_BASE_URL ?? 'http://127.0.0.1:8080';
const security = loadSecurityConfigFromEnv();
const EMAIL_REPLY_DOMAIN = process.env.EMAIL_REPLY_DOMAIN?.trim() || undefined;
const emailAdapter = createEmailAdapterFromEnv();

const authInterceptor: Interceptor = (next) => async (req) => {
  req.header.set('Authorization', `Bearer ${security.ordoToken}`);
  return next(req);
};

const transport = createConnectTransport({
  baseUrl: ORDO_BASE_URL,
  httpVersion: '2',
  interceptors: [authInterceptor],
});

export const mandateControlClient = createClient(MandateControlService, transport);
export const inboxClient = createClient(InboxService, transport);
export const radarClient = createClient(RadarService, transport);

const app = new Hono();

app.onError((err, c) => {
  if (err instanceof InboundSecurityError) {
    return c.json({ error: err.message }, err.statusCode);
  }
  if (err instanceof ConnectError) {
    return c.json({ error: err.rawMessage || err.message, code: err.code }, 502);
  }
  return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
});

app.get('/healthz', (c) => c.json({ ok: true, ordoBaseUrl: ORDO_BASE_URL }));

// --- Owner Authentication (Session Cookie + Bearer Token) ---
app.use('/api/*', requireOwnerMiddleware(security.adminToken));

app.get('/api/auth/status', (c) => {
  return c.json({
    authenticated: isOwnerAuthenticated(c, security.adminToken),
    devMode: security.devMode,
  });
});

app.post('/api/auth/login', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  if (!verifyOwnerToken(body.token, security.adminToken)) {
    return c.json({ error: 'invalid owner admin token' }, 401);
  }
  setOwnerSessionCookie(c, security.adminToken);
  return c.json({ authenticated: true });
});

app.post('/api/auth/logout', (c) => {
  clearOwnerSessionCookie(c);
  return c.json({ authenticated: false });
});

// --- Runners & OCO Budget ---
app.get('/api/runners', async (c) => {
  const res = await mandateControlClient.listRunners({ onlineOnly: false });
  return c.json(toJson(ListRunnersResponseSchema, res));
});

app.get('/api/budget', async (c) => {
  const res = await radarClient.getFocusAndBudget({});
  return c.json(toJson(GetFocusAndBudgetResponseSchema, res));
});

// --- Mandates: List, Submit CodeTask, Detail, Cancel, Live SSE ---
app.get('/api/mandates', async (c) => {
  const res = await mandateControlClient.listMandates({ limit: 50 });
  return c.json(toJson(ListMandatesResponseSchema, res));
});

interface CreateCodeTaskBody {
  repoUrl: string;
  baseRef?: string;
  goalSummary: string;
  allowPrCreation?: boolean;
  coderProfile?: string;
  reviewerProfile?: string;
  maxRounds?: number;
  maxWallSeconds?: number;
  verificationCommands?: string[];
  requiredCapabilities?: string[];
}

app.post('/api/mandates', async (c) => {
  const body = (await c.req.json()) as CreateCodeTaskBody;
  if (!body.repoUrl?.trim() || !body.goalSummary?.trim()) {
    return c.json({ error: 'repoUrl and goalSummary are required' }, 400);
  }

  const coderProfile = body.coderProfile?.trim() || 'agy:helium';
  const reviewerProfile = body.reviewerProfile?.trim() || 'agy:neon';

  // Infer required harness capabilities if caller didn't override them
  const derivedCaps = new Set<string>(body.requiredCapabilities ?? []);
  if (derivedCaps.size === 0) {
    for (const prof of [coderProfile, reviewerProfile]) {
      const harness = prof.split(':')[0]?.trim().toLowerCase();
      if (harness) derivedCaps.add(`harness.${harness}`);
    }
  }

  const mandateId = crypto.randomUUID();
  const mandate = create(MandateSchema, {
    mandateId,
    stage: ExecutionStage.COMMIT,
    requiredCapabilities: [...derivedCaps],
    minTrustLevel: TrustLevel.VERIFIED,
    budgetCap: {
      maxCostUsd: 2.0,
      maxWallSeconds: Math.max(30, Number(body.maxWallSeconds ?? 600)),
    },
    createdAt: timestampFromDate(new Date()),
    spec: {
      case: 'codeTask',
      value: create(CodeTaskSpecSchema, {
        repoUrl: body.repoUrl.trim(),
        baseRef: body.baseRef?.trim() || 'master',
        goalSummary: body.goalSummary.trim(),
        allowPrCreation: body.allowPrCreation ?? false,
        roleAssignments: [
          create(RoleAssignmentSchema, { role: 'coder', agentProfile: coderProfile }),
          create(RoleAssignmentSchema, { role: 'reviewer', agentProfile: reviewerProfile }),
        ],
        maxRounds: Math.min(10, Math.max(1, Number(body.maxRounds ?? 3))),
        verificationCommands: (body.verificationCommands ?? [])
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    },
  });

  const res = await mandateControlClient.createMandate({
    idempotencyKey: `web-${mandateId}`,
    mandate,
  });
  return c.json(toJson(CreateMandateResponseSchema, res), 201);
});

app.get('/api/mandates/:id', async (c) => {
  const mandateId = c.req.param('id');
  const [mRes, eRes] = await Promise.all([
    mandateControlClient.getMandate({ mandateId }),
    mandateControlClient.listMandateEvents({ mandateId, afterSeq: 0n, limit: 200 }),
  ]);
  return c.json({
    mandate: toJson(GetMandateResponseSchema, mRes),
    events: toJson(ListMandateEventsResponseSchema, eRes),
  });
});

app.post('/api/mandates/:id/cancel', async (c) => {
  const mandateId = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
  const res = await mandateControlClient.cancelMandate({
    mandateId,
    reason: body.reason || 'Cancelled via giftia web UI',
  });
  return c.json(toJson(CancelMandateResponseSchema, res));
});

app.get('/api/mandates/:id/events', (c) => {
  const mandateId = c.req.param('id');
  const afterSeq = BigInt(c.req.query('after_seq') ?? '0');

  return streamSSE(c, async (stream) => {
    for await (const msg of mandateControlClient.watchMandateEvents({
      mandateId,
      afterSeq,
    })) {
      if (msg.event) {
        await stream.writeSSE({
          id: msg.event.seq.toString(),
          event: 'mandate_event',
          data: JSON.stringify(toJson(MandateEventRecordSchema, msg.event)),
        });
      }
    }
  });
});

// --- Triage Inbox & Approval ---
app.get('/api/triage', async (c) => {
  const res = await inboxClient.listTriageInbox({ limit: 50 });
  return c.json(toJson(ListTriageInboxResponseSchema, res));
});

const ACTION_MAP: Record<string, ApprovalActionType> = {
  APPROVE_COMMIT: ApprovalActionType.APPROVE_COMMIT,
  APPROVE_DEEP_DIVE: ApprovalActionType.APPROVE_DEEP_DIVE,
  ARCHIVE: ApprovalActionType.ARCHIVE,
  DISMISS_NOISE: ApprovalActionType.DISMISS_NOISE,
  REJECT: ApprovalActionType.REJECT,
};

app.post('/api/triage/:id/approve', async (c) => {
  const triageId = c.req.param('id');
  const body = (await c.req.json()) as { action: string; note?: string; idempotencyKey?: string };
  const actionEnum = ACTION_MAP[body.action];
  if (!actionEnum) {
    return c.json({ error: `unsupported approval action '${body.action}'` }, 400);
  }
  const res = await inboxClient.submitApprovalAction({
    triageId,
    idempotencyKey: body.idempotencyKey || `web-approve-${triageId}-${Date.now()}`,
    action: actionEnum,
    actor: ApprovalActor.WEB_OWNER,
    note: body.note?.trim() || undefined,
    decidedAt: timestampFromDate(new Date()),
  });
  return c.json(toJson(SubmitApprovalActionResponseSchema, res));
});

// --- Mandate Artifact Reader (Diff / Review Report from ordo Spool) ---
app.get('/api/artifacts/:spoolId', async (c) => {
  const spoolId = c.req.param('spoolId');
  let headerJson: unknown = null;
  const chunks: Uint8Array[] = [];

  for await (const frame of mandateControlClient.downloadMandateArtifact({ spoolId })) {
    if (frame.payload.case === 'header') {
      headerJson = toJson(MandateArtifactHeaderSchema, frame.payload.value);
    } else if (frame.payload.case === 'chunk') {
      chunks.push(frame.payload.value);
    }
  }

  const content = Buffer.concat(chunks).toString('utf8');
  return c.json({ header: headerJson, content });
});

// --- Email Digest Sending & HMAC-Guarded Inbound Reply Routing ---
app.post('/api/email/digest/send', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { to?: string };
  const recipient = body.to?.trim() || security.ownerAllowlist[0];
  if (!recipient) {
    return c.json({ error: 'no recipient configured in body.to or OWNER_EMAIL_ALLOWLIST' }, 400);
  }

  const digestRes = await inboxClient.getLatestDigest({});
  const digestJson = toJson(GetLatestDigestResponseSchema, digestRes) as {
    digest?: DigestJsonShape;
  };
  if (!digestJson.digest) {
    return c.json({ error: 'ordo returned empty digest payload' }, 502);
  }

  const email = renderDigestEmail(digestJson.digest, recipient, EMAIL_REPLY_DOMAIN);
  const sent = await emailAdapter.send(email);
  return c.json({
    sent,
    digestId: digestJson.digest.digestId,
    itemCount: digestJson.digest.items?.length ?? 0,
    replyCodes: (digestJson.digest.emailCallbacks ?? []).map((cb) => cb.replyCode),
  });
});

app.post('/api/email/inbound', async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header('x-giftia-signature');

  const verified = verifyAndParseInboundEmail(rawBody, signature, {
    hmacSecret: security.emailInboundSecret,
    ownerAllowlist: security.ownerAllowlist,
  });

  const routeRes = await inboxClient.routeEmailReply({
    idempotencyKey: verified.messageId,
    digestId: verified.digestId,
    senderAddress: verified.senderAddress,
    dkimSpfVerified: true,
    commands: verified.commands.map((cmd) =>
      create(EmailReplyCommandSchema, {
        replyCode: cmd.replyCode,
        action: cmd.action,
        note: cmd.note,
      }),
    ),
    receivedAt: timestampFromDate(verified.receivedAt),
  });

  const jsonResult = toJson(RouteEmailReplyResponseSchema, routeRes) as {
    results?: Array<{
      triageId: string;
      newStatus: string;
      spawnedMandateIds?: string[];
    }>;
  };

  if (process.env.EMAIL_SEND_ACK !== 'false') {
    const summaryLines = (jsonResult.results ?? []).map(
      (r) =>
        `- triage=${r.triageId.slice(0, 8)} -> ${r.newStatus}` +
        (r.spawnedMandateIds?.length ? ` (spawned: ${r.spawnedMandateIds.join(', ')})` : ''),
    );
    await emailAdapter.send({
      to: verified.senderAddress,
      subject: `[ninpocho] Reply processed (${verified.commands.length} command(s))`,
      text: `Processed your reply for digest ${verified.digestId}:\n\n${summaryLines.join('\n')}`,
      html: `<p>Processed your reply for digest <code>${verified.digestId}</code>:</p><pre>${summaryLines.join('\n')}</pre>`,
    });
  }

  return c.json({
    digestId: verified.digestId,
    idempotencyKey: verified.messageId,
    result: jsonResult,
  });
});

// Serve built React SPA from ../web/dist in single-process production mode.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, '..', '..', 'web', 'dist');
if (fs.existsSync(webDistDir)) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDistDir) }));
}

console.log(`giftia server listening on http://127.0.0.1:${PORT} (ordo -> ${ORDO_BASE_URL})`);
serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' });
