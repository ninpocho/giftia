import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveSessionCookieValue,
  loadSecurityConfigFromEnv,
  verifyOwnerToken,
} from '../dist/auth.js';

test('loadSecurityConfigFromEnv fails closed when secrets are missing in production mode', () => {
  assert.throws(() => loadSecurityConfigFromEnv({}), /ORDO_TOKEN/);
  assert.throws(
    () => loadSecurityConfigFromEnv({ ORDO_TOKEN: 't1' }),
    /GIFTIA_ADMIN_TOKEN/,
  );
  assert.throws(
    () => loadSecurityConfigFromEnv({ ORDO_TOKEN: 't1', GIFTIA_ADMIN_TOKEN: 'a1' }),
    /EMAIL_INBOUND_SECRET/,
  );
});

test('loadSecurityConfigFromEnv allows dev fallbacks only with explicit GIFTIA_DEV_MODE=1', () => {
  const cfg = loadSecurityConfigFromEnv({ GIFTIA_DEV_MODE: '1' });
  assert.equal(cfg.devMode, true);
  assert.equal(cfg.adminToken, 'dev-giftia-admin-token');
  assert.equal(cfg.emailInboundSecret, 'dev-email-hmac-secret');
});

test('verifyOwnerToken and session cookie derivation work with constant-time checks', () => {
  assert.equal(verifyOwnerToken('secret-123', 'secret-123'), true);
  assert.equal(verifyOwnerToken('wrong', 'secret-123'), false);
  assert.equal(verifyOwnerToken(undefined, 'secret-123'), false);

  const s1 = deriveSessionCookieValue('secret-123');
  const s2 = deriveSessionCookieValue('secret-123');
  const s3 = deriveSessionCookieValue('other');
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
});
