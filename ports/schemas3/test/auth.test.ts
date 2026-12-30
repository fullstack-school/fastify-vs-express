import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertInvalid, startApi } from './helpers.ts';

const { pool, send, as, newUser } = await startApi();
const anonymous = as();

test('sign up, sign in and read the current user', async () => {
  const signUp = await anonymous('POST', '/users', {
    email: ' Ada@Example.com ',
    password: 'analytical',
    name: 'Ada',
  });
  assert.equal(signUp.status, 201);
  assert.deepEqual(Object.keys(signUp.body).sort(), ['created_at', 'email', 'id', 'name']);
  assert.equal(signUp.body.email, 'ada@example.com');

  const session = await anonymous('POST', '/sessions', { email: 'ADA@example.com', password: 'analytical' });
  assert.equal(session.status, 201);
  assert.ok(new Date(session.body.expires_at) > new Date());

  const me = await as(session.body.token)('GET', '/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, signUp.body);
});

test('passwords and tokens are not stored in the clear', async () => {
  const input = { email: 'secret@example.com', password: 'plain-to-see', name: 'S' };
  await anonymous('POST', '/users', input);
  const { body } = await anonymous('POST', '/sessions', { email: input.email, password: input.password });
  const { rows } = await pool.query('SELECT u.*, s.token_hash::text FROM users u JOIN sessions s ON s.user_id = u.id');
  assert.ok(rows.length > 0);
  assert.ok(!JSON.stringify(rows).includes(input.password));
  assert.ok(!JSON.stringify(rows).includes(body.token));
});

test('an email can only sign up once, whatever its case', async () => {
  const input = { email: 'twice@example.com', password: 'long enough', name: 'T' };
  assert.equal((await anonymous('POST', '/users', input)).status, 201);
  const again = await anonymous('POST', '/users', { ...input, email: 'TWICE@example.com' });
  assert.equal(again.status, 409);
  assert.ok(again.body.error.message);
});

test('sign up validates its input', async () => {
  assertInvalid(await anonymous('POST', '/users', {}), 'email', 'name', 'password');
  assertInvalid(
    await anonymous('POST', '/users', { email: 'nope', password: 'short', name: '  ' }),
    'email',
    'name',
    'password',
  );
  assertInvalid(
    await anonymous('POST', '/users', { email: 'a@example.com', password: 'long enough', name: 'a\0b' }),
    'name',
  );
});

test('sign in gives the same answer for a wrong password and an unknown email', async () => {
  await anonymous('POST', '/users', { email: 'known@example.com', password: 'long enough', name: 'K' });
  const wrong = await anonymous('POST', '/sessions', { email: 'known@example.com', password: 'not this one' });
  const unknown = await anonymous('POST', '/sessions', { email: 'unknown@example.com', password: 'not this one' });
  const nul = await anonymous('POST', '/sessions', { email: 'a\0@example.com', password: 'not this one' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(nul.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
});

test('everything else needs a valid token', async () => {
  const id = '00000000-0000-4000-8000-000000000000';
  for (const [method, path] of [
    ['GET', '/me'],
    ['POST', '/clients'],
    ['GET', '/clients'],
    ['GET', `/clients/${id}`],
    ['PATCH', `/clients/${id}`],
    ['POST', '/invoices'],
    ['GET', '/invoices'],
    ['GET', `/invoices/${id}`],
    ['PATCH', `/invoices/${id}`],
  ] as const) {
    for (const request of [anonymous, as('made-up')]) {
      const res = await request(method, path);
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
      assert.ok(res.body.error.message);
    }
  }
});

test('an expired session is refused', async () => {
  const user = await newUser();
  const { body } = await user('GET', '/me');
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [body.id]);
  assert.equal((await user('GET', '/me')).status, 401);
});

test('malformed requests get JSON errors', async () => {
  const headers = { 'content-type': 'application/json' };
  const badJson = await send('/users', { method: 'POST', headers, body: '{"email":' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error.message, 'Request body is not valid JSON');

  const notJson = await send('/users', { method: 'POST', body: 'hello' });
  assert.equal(notJson.status, 400);
  assert.match(notJson.body.error.message, /Content-Type/);

  const tooLarge = await send('/users', { method: 'POST', headers, body: JSON.stringify('x'.repeat(2 ** 21)) });
  assert.equal(tooLarge.status, 413);

  const badUrl = await anonymous('GET', '/clients/%zz');
  assert.equal(badUrl.status, 400);
  assert.ok(badUrl.body.error.message);

  const unknownPath = await anonymous('GET', '/nowhere');
  assert.equal(unknownPath.status, 404);
  assert.ok(unknownPath.body.error.message);
});
