import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { edited, outcome, PORT } from '../src/plants.ts';
import { type Postgres, startPostgres } from '../src/postgres.ts';
import { diff, type Recording, record } from '../src/replay.ts';

let postgres: Postgres;
let port: Recording;
before(async () => {
  postgres = await startPostgres();
  port = await record(postgres, PORT);
});
after(() => postgres.stop());

const body = (recording: Recording, name: string) =>
  recording.get(name)?.body as Record<string, unknown>;

/** [failing tests in the full suite, in the status-only suite, requests the replay sees change] */
const expected: Record<string, [number, number, number]> = {
  'as the agent left it': [0, 0, 0],
  'allErrors: false': [3, 0, 2],
  'exact case and slashes': [0, 0, 2],
  'maxParamLength: 100': [0, 0, 1],
  'listen on localhost only': [0, 0, 0],
  'token checked after the body': [1, 1, 1],
  'no error handler of its own': [13, 13, 75],
};
for (const [name, counts] of Object.entries(expected)) {
  test(`${name}: full suite, status-only suite and replay`, async () => {
    const { full, status, replay } = await outcome(postgres, name, port);
    assert.deepEqual([full.length, status.length, replay.size], counts);
  });
}

test('coerceTypes turns null into 0: a client with no payment term, an invoice line for free', async () => {
  const { full, status, recording } = await outcome(postgres, 'coerceTypes: "array"', port);
  assert.deepEqual([full.length, status.length], [1, 1]);
  assert.equal(body(recording, 'client, term null').payment_term_days, 0);
  assert.equal(body(recording, 'client, term true').payment_term_days, 1);
  const invoice = body(recording, 'invoice, price null');
  assert.equal(recording.get('invoice, price null')?.status, 201);
  assert.equal(invoice.total_cents, 0);
});

test('removeAdditional answers 200 to a PATCH that changes nothing', async () => {
  const { full, status, recording } = await outcome(postgres, 'removeAdditional: true', port);
  assert.deepEqual([full.length, status.length], [2, 2]);
  assert.equal(recording.get('patch client, only an unknown field')?.status, 200);
  assert.equal(recording.get('sign up, extra is_admin')?.status, 201);
});

test('a PATCH schema that allows extra fields sends them to the SQL as column names', async () => {
  const name = 'PATCH schema allows extra fields';
  const { full, status, recording } = await outcome(postgres, name, port);
  assert.deepEqual([full.length, status.length], [1, 1]);
  assert.equal(recording.get('patch client, one known, one unknown field')?.status, 500);
});

test('a field missing from the response schema disappears, with a 201', async () => {
  const name = 'response schema without a field';
  const { full, status, recording } = await outcome(postgres, name, port);
  assert.deepEqual([full.length, status.length], [1, 0]);
  assert.equal(recording.get('client')?.status, 201);
  assert.ok(!('payment_term_days' in body(recording, 'client')));
});

test('null goes out as an empty string when the response schema is not nullable', async () => {
  const name = 'response schema without nullable';
  const { full, status, recording } = await outcome(postgres, name, port);
  assert.deepEqual([full.length, status.length], [2, 0]);
  assert.equal(body(port, 'client').notes, null);
  assert.equal(body(recording, 'client').notes, '');
});

test('RETURNING * sends the password hash from Express, and the response schema drops it', async () => {
  const columns = 'RETURNING id, email, name, created_at';
  const [express, fastify] = await Promise.all(
    [
      edited('apps/express', 'express-returning-all', ['src/auth.ts', columns, 'RETURNING *']),
      edited(PORT, 'fastify-returning-all', ['src/auth.ts', columns, 'RETURNING *']),
    ].map((dir) => record(postgres, dir)),
  );
  assert.match(String(body(express, 'sign up').password_hash), /^scrypt/);
  assert.deepEqual(Object.keys(body(fastify, 'sign up')), ['id', 'email', 'name', 'created_at']);
});

test('two plugins bring back the 304 and gzipped request bodies, and change nothing else', async () => {
  const dir = edited(PORT, 'fastify-restored', [
    'src/app.ts',
    '  // Only JSON is accepted;',
    '  keepExpressExtras(app);\n  // Only JSON is accepted;',
  ]);
  const file = `${dir}/src/app.ts`;
  const source = readFileSync(file, 'utf8');
  const url = "import { keepExpressExtras } from '../../../../src/restore.ts';";
  writeFileSync(file, `${url}\n${source}`);
  const restored = await record(postgres, dir);
  const statusChanges = [...diff(port, restored)].filter(([, kind]) => kind !== 'headers');
  assert.deepEqual(statusChanges, [
    ['gzipped JSON', 'status'],
    ['GET again with If-None-Match', 'status'],
  ]);
  assert.equal(restored.get('gzipped JSON')?.status, 201);
  assert.equal(restored.get('GET again with If-None-Match')?.status, 304);
});
