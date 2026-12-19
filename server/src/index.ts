import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toJson } from '@bufbuild/protobuf';
import { createClient, type Interceptor } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  InboxService,
  ListMandatesResponseSchema,
  ListRunnersResponseSchema,
  MandateControlService,
  MandateEventRecordSchema,
  RadarService,
} from 'yezelhlev';

const PORT = Number(process.env.GIFTIA_PORT ?? 3001);
const ORDO_BASE_URL = process.env.ORDO_BASE_URL ?? 'http://127.0.0.1:8080';
const ORDO_TOKEN = process.env.ORDO_TOKEN ?? 'dev-giftia-token';

const authInterceptor: Interceptor = (next) => async (req) => {
  req.header.set('Authorization', `Bearer ${ORDO_TOKEN}`);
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

app.get('/healthz', (c) => c.json({ ok: true, ordoBaseUrl: ORDO_BASE_URL }));

app.get('/api/runners', async (c) => {
  const res = await mandateControlClient.listRunners({ onlineOnly: false });
  return c.json(toJson(ListRunnersResponseSchema, res));
});

app.get('/api/mandates', async (c) => {
  const res = await mandateControlClient.listMandates({ limit: 50 });
  return c.json(toJson(ListMandatesResponseSchema, res));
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

// Serve built React SPA from ../web/dist in single-process production mode.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, '..', '..', 'web', 'dist');
if (fs.existsSync(webDistDir)) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDistDir) }));
}

console.log(`giftia server listening on http://127.0.0.1:${PORT} (ordo -> ${ORDO_BASE_URL})`);
serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' });
