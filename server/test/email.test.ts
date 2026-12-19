import assert from 'node:assert/strict';
import test from 'node:test';
import { ApprovalActionType } from 'yezelhlev';
import {
  computeInboundHmac,
  InboundSecurityError,
  parseEmailReplyCommands,
  renderDigestEmail,
  verifyAndParseInboundEmail,
} from '../dist/email.js';

const TEST_DIGEST_ID = '11111111-2222-4333-8444-555555555555';
const TEST_SECRET = 'super-secret-hmac-key-for-tests';

test('parseEmailReplyCommands parses commands with notes and strips quoted original digest', () => {
  const body = [
    'R001 APPROVE_COMMIT looks solid, ship draft PR',
    'r002 reject needs unit test for empty input',
    'R003 ARCHIVE',
    '',
    'On Sat, Dec 19, 2026 at 10:00 PM giftia wrote:',
    '> R004 APPROVE_COMMIT should be ignored because it is quoted!',
    'R005 REJECT should also be ignored after quote header!',
  ].join('\n');

  const cmds = parseEmailReplyCommands(body);
  assert.equal(cmds.length, 3);
  assert.deepEqual(cmds[0], {
    replyCode: 'R001',
    action: ApprovalActionType.APPROVE_COMMIT,
    note: 'looks solid, ship draft PR',
  });
  assert.deepEqual(cmds[1], {
    replyCode: 'R002',
    action: ApprovalActionType.REJECT,
    note: 'needs unit test for empty input',
  });
  assert.deepEqual(cmds[2], {
    replyCode: 'R003',
    action: ApprovalActionType.ARCHIVE,
    note: undefined,
  });
});

test('renderDigestEmail includes reply codes, Digest-ID, and Reply-To plus-address', () => {
  const mail = renderDigestEmail(
    {
      digestId: TEST_DIGEST_ID,
      callbacksExpireAt: '2026-12-22T00:00:00Z',
      items: [
        {
          triageId: 'aaaa1111-2222-4333-8444-555555555555',
          title: 'CodeTask approval: parser fix',
          summary: '2 rounds passed by agy:neon',
        },
      ],
      emailCallbacks: [
        {
          replyCode: 'R001',
          triageId: 'aaaa1111-2222-4333-8444-555555555555',
        },
      ],
    },
    'owner@example.com',
    'ninpocho.dev',
  );

  assert.equal(mail.to, 'owner@example.com');
  assert.equal(mail.replyTo, `reply+${TEST_DIGEST_ID}@ninpocho.dev`);
  assert.ok(mail.subject.includes(TEST_DIGEST_ID));
  assert.ok(mail.text.includes('[R001]'));
  assert.ok(mail.html.includes('[R001]'));
});

test('verifyAndParseInboundEmail rejects forged HMAC, unverified DKIM/SPF, and non-owner sender', () => {
  const cfg = { hmacSecret: TEST_SECRET, ownerAllowlist: ['owner@example.com'] };
  const basePayload = {
    messageId: '<msg-001@mail.example.com>',
    from: 'Owner <owner@example.com>',
    to: `reply+${TEST_DIGEST_ID}@ninpocho.dev`,
    text: 'R001 APPROVE_COMMIT ship it',
    dkimVerified: true,
    spfVerified: true,
  };

  // 1. Valid request succeeds
  const rawValid = JSON.stringify(basePayload);
  const sigValid = computeInboundHmac(rawValid, TEST_SECRET);
  const verified = verifyAndParseInboundEmail(rawValid, sigValid, cfg);
  assert.equal(verified.digestId, TEST_DIGEST_ID);
  assert.equal(verified.senderAddress, 'owner@example.com');
  assert.equal(verified.commands.length, 1);

  // 2. Forged HMAC -> 401
  assert.throws(
    () => verifyAndParseInboundEmail(rawValid, 'sha256=deadbeef', cfg),
    (err: unknown) => err instanceof InboundSecurityError && err.statusCode === 401,
  );

  // 3. DKIM failed -> 403
  const rawBadDkim = JSON.stringify({ ...basePayload, dkimVerified: false });
  assert.throws(
    () => verifyAndParseInboundEmail(rawBadDkim, computeInboundHmac(rawBadDkim, TEST_SECRET), cfg),
    (err: unknown) => err instanceof InboundSecurityError && err.statusCode === 403,
  );

  // 4. Non-owner sender -> 403
  const rawAttacker = JSON.stringify({ ...basePayload, from: 'attacker@evil.com' });
  assert.throws(
    () =>
      verifyAndParseInboundEmail(rawAttacker, computeInboundHmac(rawAttacker, TEST_SECRET), cfg),
    (err: unknown) => err instanceof InboundSecurityError && err.statusCode === 403,
  );
});
