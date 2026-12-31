const assert = require('node:assert/strict');
const { test } = require('node:test');
delete process.env.PG_JWT_SECRET;
const {
  authenticate,
  databaseSettings,
  sanitizeBaggageEnduserHeader,
} = require('../src/auth');
const { buildUpstreamHeaders } = require('../src/schema/remote-subschema');
const { addGraphqlCorsHeaders } = require('../src/apollo-server');

test('anonymous database requests use the restricted website role without setting empty user.id', () => {
  assert.deepEqual(databaseSettings({}), { role: 'website' });
});

test('authenticated database requests preserve the verified subject', () => {
  assert.deepEqual(databaseSettings({ auth: { sub: 'test-user' } }), { role: 'website', 'user.id': 'test-user' });
});

test('authenticated database requests forward spellsource.jwt and honor PG_AUTHORING_ROLE', () => {
  assert.deepEqual(
    databaseSettings({ auth: { sub: 'test-user' }, token: 'signed.jwt.token' }),
    { role: 'website', 'user.id': 'test-user', 'spellsource.jwt': 'signed.jwt.token' }
  );
  const prev = process.env.PG_AUTHORING_ROLE;
  process.env.PG_AUTHORING_ROLE = 'spellsource_authoring_app';
  try {
    assert.deepEqual(
      databaseSettings({ auth: { sub: 'test-user' }, token: 'signed.jwt.token' }),
      { role: 'spellsource_authoring_app', 'user.id': 'test-user', 'spellsource.jwt': 'signed.jwt.token' }
    );
    assert.deepEqual(
      databaseSettings({}),
      { role: 'spellsource_authoring_app' }
    );
  } finally {
    if (prev === undefined) delete process.env.PG_AUTHORING_ROLE;
    else process.env.PG_AUTHORING_ROLE = prev;
  }
});

test('the former fallback admin token is rejected', async () => {
  const request = { header: () => 'Bearer Ice Block', headers: {} };
  await new Promise((resolve, reject) => {
    const response = { status(code) { assert.equal(code, 401); return this; }, json() { resolve(); } };
    authenticate(request, response, () => reject(new Error('Fallback token bypassed verification')));
  });
  assert.equal(request.admin, undefined);
});

test('spoofed enduser.id in W3C baggage is stripped for anonymous callers and pinned for verified users', () => {
  assert.equal(
    sanitizeBaggageEnduserHeader('enduser.id=victim-sub,spellsource.project_id=proj-1', undefined),
    'spellsource.project_id=proj-1'
  );
  assert.equal(
    sanitizeBaggageEnduserHeader('enduser.id=victim-sub,spellsource.project_id=proj-1', 'real-user-1'),
    'spellsource.project_id=proj-1,enduser.id=real-user-1'
  );
  const adminHeaders = buildUpstreamHeaders({
    context: {
      admin: true,
      token: 'super-secret-pg-jwt-token',
      headers: { baggage: 'enduser.id=spoofed' },
    },
  });
  assert.equal(adminHeaders.Authorization, undefined);
  assert.equal(adminHeaders.baggage, undefined);
});

test('addGraphqlCorsHeaders rejects third-party studio.apollographql.com and allows spellsource.com', () => {
  const studioHeaders = {};
  addGraphqlCorsHeaders(
    { method: 'POST', headers: { origin: 'https://studio.apollographql.com' } },
    { setHeader(k, v) { studioHeaders[k] = v; } },
    () => {}
  );
  assert.equal(studioHeaders['access-control-allow-origin'], undefined);

  const allowedHeaders = {};
  addGraphqlCorsHeaders(
    { method: 'POST', headers: { origin: 'https://spellsource.com' } },
    { setHeader(k, v) { allowedHeaders[k] = v; } },
    () => {}
  );
  assert.equal(allowedHeaders['access-control-allow-origin'], 'https://spellsource.com');
});
