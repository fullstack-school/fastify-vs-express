import { gzipSync } from 'node:zlib';
import { type Answer, type Sent, send } from './app.ts';

/** Sends every request to one server, in order, and calls `record` with each answer. */
export async function sendAll(port: number, record: (name: string, answer: Answer) => void) {
  const at = async (name: string, method: string, path: string, sent?: Sent) => {
    const answer = await send(port, method, path, sent);
    record(name, answer);
    return answer.body as { id: string; token: string };
  };
  const JSON_TYPE = { 'content-type': 'application/json' };

  // Accounts
  const user = { email: 'ada@example.com', password: 'correct horse', name: 'Ada' };
  await at('sign up', 'POST', '/users', { json: user });
  await at('sign up twice', 'POST', '/users', { json: user });
  for (const [name, extra] of Object.entries({
    'name: 123': { name: 123 },
    'password: 123456789': { password: 123456789 },
    'extra is_admin': { is_admin: true },
  })) {
    const json = { ...user, email: `${name.replace(/\W/g, '')}@example.com`, ...extra };
    await at(`sign up, ${name}`, 'POST', '/users', { json });
  }
  const { email, password } = user;
  const { token } = await at('sign in', 'POST', '/sessions', { json: { email, password } });
  await at('sign in, wrong password', 'POST', '/sessions', { json: { email, password: 'no' } });
  const auth = { authorization: `Bearer ${token}` };
  const signedIn = (name: string, method: string, path: string, sent: Sent = {}) =>
    at(name, method, path, { ...sent, headers: { ...auth, ...sent.headers } });
  await signedIn('me', 'GET', '/me');
  await at('me, no token', 'GET', '/me');
  await at('no token and bad JSON', 'POST', '/clients', { raw: '{bad', headers: JSON_TYPE });
  await at('no token, unknown path under /clients', 'GET', '/clients/a/b');

  // Clients
  const acme = {
    name: 'Acme',
    email: 'billing@acme.example',
    phone: '+44 20 7946 0000',
    postcode: 'SW1A 1AA',
  };
  const client = await signedIn('client', 'POST', '/clients', { json: acme });
  let n = 0;
  for (const [name, extra] of Object.entries({
    'term "30"': { payment_term_days: '30' },
    'term true': { payment_term_days: true },
    'term null': { payment_term_days: null },
    'term ""': { payment_term_days: '' },
    'term 1.5': { payment_term_days: 1.5 },
    'term [14]': { payment_term_days: [14] },
    'phone as a number': { phone: 442079460000 },
    'postcode as a number': { postcode: 90210 },
    'notes: 5': { notes: 5 },
    'blank notes': { notes: '' },
    'notes with spaces': { notes: '  hi ' },
    'extra vat': { vat: 'GB1' },
    'name null': { name: null },
    'name of spaces': { name: '  ' },
    'two bad fields': { name: '', phone: 'x' },
    'email with spaces': { email: ' billing@acme.example ' },
    'NUL in the name': { name: 'a\0b' },
  })) {
    // A name of its own for each, so the list sorts the same way on every server.
    await signedIn(`client, ${name}`, 'POST', '/clients', {
      json: { ...acme, name: `Acme ${++n}`, ...extra },
    });
  }
  const clientPath = `/clients/${client.id}`;
  for (const [name, json] of Object.entries({
    'term "14"': { payment_term_days: '14' },
    'only an unknown field': { user_id: 'x' },
    'one known, one unknown field': { postcode: 'E1 6AN', vat: '1' },
    'no fields': {},
  })) {
    await signedIn(`patch client, ${name}`, 'PATCH', clientPath, { json });
  }
  await signedIn('get client', 'GET', clientPath);

  // Invoices
  const item = { description: 'Design', quantity: 3, unit_price_cents: 1000 };
  const invoice = { client_id: client.id, line_items: [item], due_date: '2028-02-29' };
  const created = await signedIn('invoice', 'POST', '/invoices', { json: invoice });
  for (const [name, extra] of Object.entries({
    'quantity "3"': { line_items: [{ ...item, quantity: '3' }] },
    'quantity true': { line_items: [{ ...item, quantity: true }] },
    'price null': { line_items: [{ ...item, unit_price_cents: null }] },
    'price ""': { line_items: [{ ...item, unit_price_cents: '' }] },
    'line_items as one object': { line_items: item },
    'extra field in an item': { line_items: [{ ...item, discount: 10 }] },
    'due date null': { due_date: null },
    'impossible date': { due_date: '2027-02-29' },
    'two bad items': {
      line_items: [
        { ...item, quantity: 0 },
        { ...item, quantity: 0 },
      ],
    },
    'no items': { line_items: [] },
    'total too large': {
      line_items: [{ ...item, quantity: 2147483647, unit_price_cents: 2147483647 }],
    },
    'client id in capitals': { client_id: client.id.toUpperCase() },
  })) {
    await signedIn(`invoice, ${name}`, 'POST', '/invoices', { json: { ...invoice, ...extra } });
  }
  await signedIn('get invoice', 'GET', `/invoices/${created.id}`);
  await signedIn('patch invoice', 'PATCH', `/invoices/${created.id}`, { json: { status: 'sent' } });
  for (const query of [
    '',
    '?status=sent',
    '?status=void',
    '?status=sent&status=paid',
    '?limit=2',
    '?limit=',
    '?limit=abc',
    '?limit=1.0',
    '?limit=%201',
    '?limit=1e1',
    '?limit=+5',
    '?limit=101',
    '?limit=1&limit=2',
    '?limit=1&limit=1',
    '?offset=-1',
    '?page=2',
    '?client_id=',
    '?client_id[a]=1',
  ]) {
    await signedIn(`GET /invoices${query}`, 'GET', `/invoices${query}`);
  }

  // Paths and methods
  await signedIn('id that is not a UUID', 'GET', '/clients/nope');
  await signedIn('id of 101 characters', 'GET', `/clients/${'a'.repeat(101)}`);
  await signedIn('id nobody has', 'GET', '/clients/00000000-0000-4000-8000-000000000000');
  await signedIn('id with a broken escape', 'GET', '/clients/%zz');
  await signedIn('GET /clients/', 'GET', '/clients/');
  await signedIn('GET /Clients', 'GET', '/Clients');
  await signedIn('GET //clients', 'GET', '//clients');
  await signedIn('trailing slash after an id', 'GET', `${clientPath}/`);
  await at('unknown path', 'GET', '/nope');
  await signedIn('unknown path, signed in', 'GET', '/nope');
  await signedIn('DELETE a client', 'DELETE', clientPath);
  await at('DELETE /users', 'DELETE', '/users');
  await signedIn('HEAD /clients', 'HEAD', '/clients');
  await at('OPTIONS /users', 'OPTIONS', '/users');

  // Bodies
  const text = JSON.stringify({ ...acme, name: 'Raw' });
  const filled = (field: string, length: number) =>
    JSON.stringify({ ...acme, [field]: 'x'.repeat(length) });
  const bodies: [string, string | Buffer, Record<string, string>][] = [
    ['broken JSON', '{bad', JSON_TYPE],
    ['empty JSON body', '', JSON_TYPE],
    ['no content type', text, {}],
    ['text/plain', text, { 'content-type': 'text/plain' }],
    ['form body', 'name=a', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['application/vnd.api+json', text, { 'content-type': 'application/vnd.api+json' }],
    ['gzipped JSON', gzipSync(text), { ...JSON_TYPE, 'content-encoding': 'gzip' }],
    ['JSON array', '[]', JSON_TYPE],
    ['JSON string', '"hi"', JSON_TYPE],
    ['JSON null', 'null', JSON_TYPE],
    ['JSON with a byte order mark', `\ufeff${text}`, JSON_TYPE],
    ['__proto__ in the body', `${text.slice(0, -1)},"__proto__":{"a":1}}`, JSON_TYPE],
    ['charset=utf-16', text, { 'content-type': 'application/json; charset=utf-16' }],
    ['charset=latin1', text, { 'content-type': 'application/json; charset=latin1' }],
    ['200 KB of notes', filled('notes', 200 * 1024), JSON_TYPE],
    ['1,022 KB in an unknown field', filled('vat', 1022 * 1024), JSON_TYPE],
    ['1.1 MB of notes', filled('notes', 1127 * 1024), JSON_TYPE],
  ];
  for (const [name, raw, headers] of bodies) {
    await signedIn(name, 'POST', '/clients', { raw, headers });
  }
  await signedIn('PATCH with no body', 'PATCH', clientPath);
  await signedIn('GET with a JSON content type', 'GET', '/me', { headers: JSON_TYPE });

  // Caching: ask again with the ETag the server sent
  const first = await send(port, 'GET', clientPath, { headers: auth });
  const known = first.headers.etag ?? '"none sent"';
  await signedIn('GET again with If-None-Match', 'GET', clientPath, {
    headers: { 'if-none-match': known },
  });
}
