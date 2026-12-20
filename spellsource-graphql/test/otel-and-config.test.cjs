const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer, request: httpRequest } = require('node:http');
const { generateKeyPairSync } = require('node:crypto');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const { buildSchema, graphql } = require('graphql');

test('resolveAllowedIssuers honors KEYCLOAK_TRUSTED_ISSUERS, KEYCLOAK_ALLOWED_ISSUERS, and KEYCLOAK_ISSUER', () => {
  const { resolveAllowedIssuers } = require('../src/config');

  assert.deepEqual(
    resolveAllowedIssuers(
      {
        KEYCLOAK_TRUSTED_ISSUERS:
          'https://login.spellsource.com/realms/hiddenswitch, https://login.playspellsource.com/realms/hiddenswitch',
      },
      'http://keycloak:9090',
      'hiddenswitch'
    ),
    [
      'https://login.spellsource.com/realms/hiddenswitch',
      'https://login.playspellsource.com/realms/hiddenswitch',
    ]
  );

  assert.deepEqual(
    resolveAllowedIssuers(
      {
        KEYCLOAK_ALLOWED_ISSUERS: 'https://primary.example/realms/hs',
        KEYCLOAK_TRUSTED_ISSUERS: 'https://ignored.example/realms/hs',
      },
      'http://keycloak:9090',
      'hiddenswitch'
    ),
    ['https://primary.example/realms/hs']
  );

  assert.deepEqual(
    resolveAllowedIssuers({}, 'http://keycloak:9090/', 'hiddenswitch'),
    ['http://keycloak:9090/realms/hiddenswitch']
  );
});

test('KEYCLOAK_JWKS_URL avoids public ingress hairpinning for primary issuer while preserving secondary external issuer JWKS', async (t) => {
  const primaryPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const secondaryPair = generateKeyPairSync('rsa', { modulusLength: 2048 });

  const toJwk = (pubKey, kid) => ({
    ...pubKey.export({ format: 'jwk' }),
    kid,
    use: 'sig',
    alg: 'RS256',
  });

  let internalHits = 0;
  const internalJwksServer = createServer((req, res) => {
    internalHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [toJwk(primaryPair.publicKey, 'primary-kid')] }));
  });
  internalJwksServer.listen(0, '127.0.0.1');
  await once(internalJwksServer, 'listening');
  t.after(() => internalJwksServer.close());

  let secondaryHits = 0;
  const secondaryJwksServer = createServer((req, res) => {
    if (req.url === '/realms/partner/protocol/openid-connect/certs') {
      secondaryHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [toJwk(secondaryPair.publicKey, 'secondary-kid')] }));
      return;
    }
    res.writeHead(404).end();
  });
  secondaryJwksServer.listen(0, '127.0.0.1');
  await once(secondaryJwksServer, 'listening');
  t.after(() => secondaryJwksServer.close());

  const internalPort = internalJwksServer.address().port;
  const secondaryPort = secondaryJwksServer.address().port;
  const primaryIssuer = 'https://login.spellsource.com/realms/hiddenswitch';
  const secondaryIssuer = `http://127.0.0.1:${secondaryPort}/realms/partner`;

  const { createBearerTokenVerifier } = require('../src/auth');
  const verify = createBearerTokenVerifier({
    allowedIssuers: [primaryIssuer, secondaryIssuer],
    primaryIssuer,
    keycloakUrl: 'http://keycloak.internal:9090',
    realm: 'hiddenswitch',
    keycloakJwksUrl: `http://127.0.0.1:${internalPort}/realms/hiddenswitch/protocol/openid-connect/certs`,
  });

  const primaryToken = jwt.sign(
    { sub: 'user-primary', iss: primaryIssuer },
    primaryPair.privateKey,
    { algorithm: 'RS256', keyid: 'primary-kid', expiresIn: '1m' }
  );
  const secondaryToken = jwt.sign(
    { sub: 'user-secondary', iss: secondaryIssuer },
    secondaryPair.privateKey,
    { algorithm: 'RS256', keyid: 'secondary-kid', expiresIn: '1m' }
  );
  const untrustedToken = jwt.sign(
    { sub: 'user-evil', iss: 'https://evil.invalid/realms/hiddenswitch' },
    primaryPair.privateKey,
    { algorithm: 'RS256', keyid: 'primary-kid', expiresIn: '1m' }
  );

  const decodedPrimary = await verify(primaryToken);
  assert.equal(decodedPrimary.sub, 'user-primary');
  assert.equal(internalHits, 1);
  assert.equal(secondaryHits, 0);

  const decodedSecondary = await verify(secondaryToken);
  assert.equal(decodedSecondary.sub, 'user-secondary');
  assert.equal(secondaryHits, 1);

  await assert.rejects(() => verify(untrustedToken), /jwt issuer invalid/);
});

test('W3C traceparent, tracestate, and baggage forward across stitched HTTP executor and BaggageAttributesSpanProcessor', async (t) => {
  require('../src/tracing');
  const { context: otelContext, propagation, trace } = require('@opentelemetry/api');
  const {
    BaggageAttributesSpanProcessor,
    resolveOtlpTracesUrl,
    shouldIgnoreHealthPath,
  } = require('../src/tracing');

  assert.equal(resolveOtlpTracesUrl(''), '');
  assert.equal(
    resolveOtlpTracesUrl('http://otel-collector:4318/'),
    'http://otel-collector:4318/v1/traces'
  );
  assert.equal(shouldIgnoreHealthPath('/'), true);
  assert.equal(shouldIgnoreHealthPath('/readiness'), true);
  assert.equal(shouldIgnoreHealthPath('/graphql'), false);

  const processor = new BaggageAttributesSpanProcessor();
  const capturedAttrs = {};
  const ctxWithBaggage = propagation.setBaggage(
    otelContext.active(),
    propagation.createBaggage({
      'enduser.id': { value: 'user-123' },
      'spellsource.thread_id': { value: 'thread-456' },
      'other.key': { value: 'ignored' },
    })
  );
  processor.onStart(
    {
      setAttribute(k, v) {
        capturedAttrs[k] = v;
      },
    },
    ctxWithBaggage
  );
  assert.deepEqual(capturedAttrs, {
    'enduser.id': 'user-123',
    'spellsource.thread_id': 'thread-456',
  });

  const upstream = buildSchema('type Query { traceCheck: Boolean! }');
  let receivedHeaders = null;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { query, variables } = JSON.parse(Buffer.concat(chunks));
    receivedHeaders = req.headers;
    const result = await graphql({
      schema: upstream,
      source: query,
      variableValues: variables,
      rootValue: { traceCheck: () => true },
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  process.env.SPELLSOURCE_HOST = '127.0.0.1';
  process.env.SPELLSOURCE_PORT = String(server.address().port);
  delete require.cache[require.resolve('../src/config')];
  delete require.cache[require.resolve('../src/schema/spellsource')];

  const { buildUpstreamHeaders, createSpellsourceSchema } = require('../src/schema/spellsource');
  const incomingTraceparent = '00-00012030405060708090a0b0c0d0e0f3-1122334455667788-01';
  const incomingBaggage = 'enduser.id=user-123,spellsource.thread_id=thread-456';

  const directHeaders = buildUpstreamHeaders({
    context: {
      token: 'jwt-abc',
      headers: {
        traceparent: incomingTraceparent,
        tracestate: 'vendor=1',
        baggage: incomingBaggage,
      },
    },
  });
  assert.equal(directHeaders.Authorization, 'Bearer jwt-abc');
  assert.equal(directHeaders.traceparent, incomingTraceparent);
  assert.equal(directHeaders.tracestate, 'vendor=1');
  assert.equal(directHeaders.baggage, incomingBaggage);

  const schema = await createSpellsourceSchema();
  const activeSpanContext = {
    traceId: '00012030405060708090a0b0c0d0e0f3',
    spanId: '99aabbccddeeff00',
    traceFlags: 1,
    isRemote: false,
  };
  const activeCtx = propagation.setBaggage(
    trace.setSpanContext(otelContext.active(), activeSpanContext),
    propagation.createBaggage({
      'enduser.id': { value: 'user-123' },
      'spellsource.project_id': { value: 'proj-789' },
    })
  );

  const execRes = await otelContext.with(activeCtx, () =>
    graphql({
      schema,
      source: '{ traceCheck }',
      contextValue: { token: 'jwt-xyz', headers: {} },
    })
  );
  assert.equal(execRes.data?.traceCheck, true);
  assert.equal(receivedHeaders.authorization, 'Bearer jwt-xyz');
  assert.match(
    receivedHeaders.traceparent,
    /^00-00012030405060708090a0b0c0d0e0f3-[0-9a-f]{16}-01$/
  );
  assert.match(receivedHeaders.baggage, /enduser\.id=user-123/);
  assert.match(receivedHeaders.baggage, /spellsource\.project_id=proj-789/);
});

test('/traces and /graphql/traces proxy Unity client trace batches and CORS preflights to spellsource-server', async (t) => {
  const receivedBatches = [];
  const upstreamCollector = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    receivedBatches.push({ url: req.url, headers: req.headers, body });
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accepted: Array.isArray(body.spans) ? body.spans.length : 0 }));
  });
  upstreamCollector.listen(0, '127.0.0.1');
  await once(upstreamCollector, 'listening');
  t.after(() => upstreamCollector.close());

  const { registerTracesProxyRoutes } = require('../src/traces-proxy');
  const app = express();
  registerTracesProxyRoutes(app, () => ({
    host: '127.0.0.1',
    port: upstreamCollector.address().port,
  }));
  const proxyServer = createServer(app);
  proxyServer.listen(0, '127.0.0.1');
  await once(proxyServer, 'listening');
  t.after(() => proxyServer.close());

  const proxyPort = proxyServer.address().port;

  const sendRawHttp = (method, path, headers = {}, bodyStr = '') =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: proxyPort,
          method,
          path,
          headers,
        },
        async (res) => {
          const chunks = [];
          for await (const c of res) chunks.push(c);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf-8'),
          });
        }
      );
      req.on('error', reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });

  const preflight = await sendRawHttp('OPTIONS', '/graphql/traces');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], '*');

  const batchPayload = JSON.stringify({
    serviceName: 'spellsource-unity-client',
    spans: [
      {
        traceId: '00012030405060708090a0b0c0d0e0f4',
        spanId: '1111222233334444',
        parentSpanId: '0',
        operationName: 'Client/GameSession',
      },
    ],
  });

  for (const route of ['/traces', '/graphql/traces']) {
    const res = await sendRawHttp(
      'POST',
      route,
      {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(batchPayload),
        traceparent: '00-00012030405060708090a0b0c0d0e0f4-1111222233334444-01',
      },
      batchPayload
    );
    assert.equal(res.status, 202);
    assert.deepEqual(JSON.parse(res.body), { accepted: 1 });
  }

  assert.equal(receivedBatches.length, 2);
  assert.equal(receivedBatches[0].url, '/traces');
  assert.equal(receivedBatches[1].url, '/traces');
  assert.match(
    receivedBatches[0].headers.traceparent,
    /^00-00012030405060708090a0b0c0d0e0f4-[0-9a-f]{16}-01$/
  );
});
