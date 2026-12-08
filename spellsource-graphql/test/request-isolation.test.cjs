const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { buildSchema, graphql } = require('graphql');

test('each delegated query forwards its own request headers', async (t) => {
  const upstream = buildSchema('type Query { ping: Boolean! }');
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { query, variables } = JSON.parse(Buffer.concat(chunks));
    const result = await graphql({
      schema: upstream,
      source: query,
      variableValues: variables,
      rootValue: {
        ping: async () => {
          received.push(req.headers.authorization ?? 'anonymous');
          await delay(30);
          return true;
        },
      },
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  process.env.SPELLSOURCE_HOST = '127.0.0.1';
  process.env.SPELLSOURCE_PORT = String(server.address().port);

  const { createSpellsourceSchema } = require('../src/schema/spellsource');
  const schema = await createSpellsourceSchema();
  const results = await Promise.all([{}, { token: 'fixture-a' }, { token: 'fixture-b' }].map(
    contextValue => graphql({ schema, source: '{ ping }', contextValue })
  ));
  for (const result of results) assert.equal(result.data?.ping, true);
  assert.deepEqual(received.sort(), ['Bearer fixture-a', 'Bearer fixture-b', 'anonymous']);
});
