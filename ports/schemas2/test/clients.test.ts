import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertInvalid, clientInput, startApi } from './helpers.ts';

const { newUser } = await startApi();

test('create a client with defaults and read it back', async () => {
  const user = await newUser();
  const created = await user('POST', '/clients', clientInput);
  assert.equal(created.status, 201);
  const { id, created_at, updated_at, ...rest } = created.body;
  assert.ok(id && created_at && updated_at);
  assert.deepEqual(rest, { ...clientInput, notes: null, payment_term_days: 30 });

  const fetched = await user('GET', `/clients/${id}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.body, created.body);
});

test('list clients by name', async () => {
  const user = await newUser();
  assert.deepEqual((await user('GET', '/clients')).body, { clients: [] });
  for (const name of ['beta', 'Alpha', 'Gamma']) await user('POST', '/clients', { ...clientInput, name });
  const { body } = await user('GET', '/clients');
  assert.deepEqual(body.clients.map((c: { name: string }) => c.name), ['Alpha', 'beta', 'Gamma']);
});

test('patch changes only the given fields', async () => {
  const user = await newUser();
  const { body: client } = await user('POST', '/clients', { ...clientInput, notes: 'VIP', payment_term_days: 14 });

  const patched = await user('PATCH', `/clients/${client.id}`, { phone: '(555) 010-9999 ext. 12', notes: null });
  assert.equal(patched.status, 200);
  assert.deepEqual(patched.body, {
    ...client,
    phone: '(555) 010-9999 ext. 12',
    notes: null,
    updated_at: patched.body.updated_at,
  });
  assert.deepEqual((await user('GET', `/clients/${client.id}`)).body, patched.body);
});

test('validates client input', async () => {
  const user = await newUser();
  assertInvalid(await user('POST', '/clients', {}), 'email', 'name', 'phone', 'postcode');
  for (const [field, value] of [
    ['name', ''],
    ['email', 'nope'],
    ['phone', 'call me'],
    ['phone', '12'],
    ['postcode', '???'],
    ['notes', 5],
    ['payment_term_days', -1],
    ['payment_term_days', 1.5],
    ['payment_term_days', '30'],
  ] as const) {
    assertInvalid(await user('POST', '/clients', { ...clientInput, [field]: value }), field);
  }

  const { body: client } = await user('POST', '/clients', clientInput);
  assertInvalid(await user('PATCH', `/clients/${client.id}`, { name: null }), 'name');
  assert.equal((await user('PATCH', `/clients/${client.id}`, {})).status, 400);
  assertInvalid(await user('PATCH', `/clients/${client.id}`, { user_id: client.id }), 'user_id');
  assert.deepEqual((await user('GET', `/clients/${client.id}`)).body, client);
});

test('trims input before checking it, and blank notes become null', async () => {
  const user = await newUser();
  const padded = Object.fromEntries(Object.entries(clientInput).map(([field, value]) => [field, `  ${value} `]));
  const { status, body } = await user('POST', '/clients', { ...padded, notes: '  ' });
  assert.equal(status, 201);
  assert.deepEqual({ ...body, ...clientInput, notes: null }, body);
});

test('unknown fields are refused, and malformed ids are not found', async () => {
  const user = await newUser();
  assertInvalid(await user('POST', '/clients', { ...clientInput, extra: 1 }), 'extra');
  const { body: client } = await user('POST', '/clients', clientInput);
  for (const id of [`urn:uuid:${client.id}`, 'a'.repeat(300)]) {
    assert.equal((await user('GET', `/clients/${id}`)).status, 404);
  }
});

test("other users' clients look like they do not exist", async () => {
  const owner = await newUser();
  const other = await newUser();
  const { body: client } = await owner('POST', '/clients', clientInput);

  assert.equal((await other('GET', `/clients/${client.id}`)).status, 404);
  assert.equal((await other('PATCH', `/clients/${client.id}`, { name: 'Mine now' })).status, 404);
  assert.deepEqual((await other('GET', '/clients')).body.clients, []);
  assert.deepEqual((await owner('GET', `/clients/${client.id}`)).body, client);
  assert.equal((await owner('GET', '/clients/not-an-id')).status, 404);
});
