const assert = require('node:assert/strict');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');
const { generateKeyPairSync } = require('node:crypto');

test('JWT verification accepts valid signatures and rejects tampering on the supported Node runtime', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const token = jwt.sign({ sub: 'runtime-test' }, privateKey, { algorithm: 'RS256', expiresIn: '1m' });
  assert.equal(jwt.verify(token, publicKey, { algorithms: ['RS256'] }).sub, 'runtime-test');
  const parts = token.split('.');
  parts[1] = Buffer.from(JSON.stringify({ sub: 'different-user' })).toString('base64url');
  assert.throws(() => jwt.verify(parts.join('.'), publicKey, { algorithms: ['RS256'] }), /invalid signature/);
  const hmac = jwt.sign({ sub: 'runtime-test' }, 'test-only-signing-key', { algorithm: 'HS256' });
  assert.equal(jwt.verify(hmac, 'test-only-signing-key', { algorithms: ['HS256'] }).sub, 'runtime-test');
  assert.throws(() => jwt.verify(hmac, 'different-signing-key', { algorithms: ['HS256'] }), /invalid signature/);

  const multiIssuers = [
    'https://login.spellsource.com/realms/hiddenswitch',
    'https://login.playspellsource.com/realms/hiddenswitch',
  ];
  const canonicalToken = jwt.sign(
    { sub: 'canonical-user', iss: 'https://login.spellsource.com/realms/hiddenswitch' },
    privateKey,
    { algorithm: 'RS256', expiresIn: '1m' }
  );
  const legacyToken = jwt.sign(
    { sub: 'legacy-user', iss: 'https://login.playspellsource.com/realms/hiddenswitch' },
    privateKey,
    { algorithm: 'RS256', expiresIn: '1m' }
  );
  const untrustedToken = jwt.sign(
    { sub: 'evil-user', iss: 'https://evil.example/realms/hiddenswitch' },
    privateKey,
    { algorithm: 'RS256', expiresIn: '1m' }
  );
  assert.equal(jwt.verify(canonicalToken, publicKey, { algorithms: ['RS256'], issuer: multiIssuers }).sub, 'canonical-user');
  assert.equal(jwt.verify(legacyToken, publicKey, { algorithms: ['RS256'], issuer: multiIssuers }).sub, 'legacy-user');
  assert.throws(() => jwt.verify(untrustedToken, publicKey, { algorithms: ['RS256'], issuer: multiIssuers }), /jwt issuer invalid/);
});
