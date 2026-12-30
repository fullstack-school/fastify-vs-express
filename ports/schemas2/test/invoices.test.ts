import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertInvalid, clientInput, startApi, type Request } from './helpers.ts';

const { pool, newUser } = await startApi();

const lineItems = [
  { description: 'Design', quantity: 3, unit_price_cents: 12_550 },
  { description: 'Hosting', quantity: 1, unit_price_cents: 999 },
];

async function newClient(user: Request, extra = {}): Promise<any> {
  const res = await user('POST', '/clients', { ...clientInput, ...extra });
  assert.equal(res.status, 201);
  return res.body;
}

async function newInvoice(user: Request, client: { id: string }, extra = {}): Promise<any> {
  const res = await user('POST', '/invoices', { client_id: client.id, line_items: lineItems, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const ids = (body: any): string[] => body.invoices.map((invoice: { id: string }) => invoice.id);

test('create an invoice and read it back', async () => {
  const user = await newUser();
  const client = await newClient(user);
  const invoice = await newInvoice(user, client, { due_date: '2028-02-29', notes: 'Thanks' });

  assert.equal(invoice.status, 'draft');
  assert.equal(invoice.due_date, '2028-02-29');
  assert.equal(invoice.notes, 'Thanks');
  assert.equal(invoice.total_cents, 38_649);
  assert.deepEqual(invoice.client, { id: client.id, ...clientInput });
  assert.deepEqual(invoice.line_items, [
    { ...lineItems[0], total_cents: 37_650 },
    { ...lineItems[1], total_cents: 999 },
  ]);

  const fetched = await user('GET', `/invoices/${invoice.id}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.body, invoice);
});

test("the due date defaults to the client's payment term", async () => {
  const user = await newUser();
  const invoice = await newInvoice(user, await newClient(user, { payment_term_days: 14 }));
  const expected = new Date(invoice.created_at);
  expected.setUTCDate(expected.getUTCDate() + 14);
  assert.equal(invoice.due_date, expected.toISOString().slice(0, 10));
});

test('totals beyond 32 bits are exact, and beyond exact numbers are refused', async () => {
  const user = await newUser();
  const client = await newClient(user);
  const max = 2 ** 31 - 1;
  const big = { description: 'Big', quantity: 1_000_001, unit_price_cents: max };
  assert.equal((await newInvoice(user, client, { line_items: [big] })).total_cents, 1_000_001 * max);
  assertInvalid(
    await user('POST', '/invoices', { client_id: client.id, line_items: [{ ...big, quantity: max }] }),
    'line_items',
  );
});

test('validates new invoices and saves nothing when they are invalid', async () => {
  const user = await newUser();
  const client = await newClient(user);
  const valid = { client_id: client.id, line_items: lineItems };
  const before = (await pool.query('SELECT count(*) FROM invoices')).rows[0].count;

  assertInvalid(await user('POST', '/invoices', {}), 'client_id', 'line_items');
  assertInvalid(await user('POST', '/invoices', { ...valid, line_items: [] }), 'line_items');
  assertInvalid(await user('POST', '/invoices', { ...valid, client_id: 'x' }), 'client_id');
  for (const due_date of ['2027-02-29', '0000-01-01', '01/02/2027', 5]) {
    assertInvalid(await user('POST', '/invoices', { ...valid, due_date }), 'due_date');
  }
  for (const [field, value] of [
    ['description', ' '],
    ['quantity', 0],
    ['quantity', 1.5],
    ['unit_price_cents', -1],
    ['unit_price_cents', 9.99],
    ['unit_price_cents', 2 ** 31],
  ] as const) {
    const line_items = [lineItems[0], { ...lineItems[1], [field]: value }];
    assertInvalid(await user('POST', '/invoices', { ...valid, line_items }), `line_items.1.${field}`);
  }
  assert.equal((await pool.query('SELECT count(*) FROM invoices')).rows[0].count, before);
});

test('patch changes due date, notes and status only', async () => {
  const user = await newUser();
  const invoice = await newInvoice(user, await newClient(user), { notes: 'Draft' });
  const path = `/invoices/${invoice.id}`;

  const sent = await user('PATCH', path, { status: 'sent' });
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body, { ...invoice, status: 'sent', updated_at: sent.body.updated_at });

  const paid = await user('PATCH', path, { status: 'paid', due_date: '2030-01-31', notes: null });
  assert.deepEqual(paid.body, {
    ...invoice,
    status: 'paid',
    due_date: '2030-01-31',
    notes: null,
    updated_at: paid.body.updated_at,
  });

  assertInvalid(await user('PATCH', path, { status: 'void' }), 'status');
  assertInvalid(await user('PATCH', path, { due_date: null }), 'due_date');
  assertInvalid(await user('PATCH', path, { line_items: [] }), 'line_items');
  assert.equal((await user('PATCH', path, {})).status, 400);
  assert.deepEqual((await user('GET', path)).body, paid.body);
});

test('list invoices with filters and paging, newest first', async () => {
  const user = await newUser();
  const [a, b] = [await newClient(user), await newClient(user)];
  const first = await newInvoice(user, a);
  const second = await newInvoice(user, b);
  const third = await newInvoice(user, a);
  await user('PATCH', `/invoices/${first.id}`, { status: 'sent' });
  await user('PATCH', `/invoices/${second.id}`, { status: 'sent' });

  const all = await user('GET', '/invoices');
  assert.equal(all.status, 200);
  assert.deepEqual(ids(all.body), [third.id, second.id, first.id]);
  assert.deepEqual([all.body.total_count, all.body.limit, all.body.offset], [3, 50, 0]);
  const { line_items, ...summary } = third;
  assert.deepEqual(all.body.invoices[0], summary);

  assert.deepEqual(ids((await user('GET', '/invoices?status=sent')).body), [second.id, first.id]);
  assert.deepEqual(ids((await user('GET', `/invoices?client_id=${a.id}`)).body), [third.id, first.id]);
  assert.deepEqual(ids((await user('GET', `/invoices?client_id=${a.id}&status=sent`)).body), [first.id]);

  const page = await user('GET', '/invoices?limit=1&offset=1');
  assert.deepEqual(ids(page.body), [second.id]);
  assert.equal(page.body.total_count, 3);
  assert.deepEqual(ids((await user('GET', '/invoices?offset=10')).body), []);
});

test('validates list parameters', async () => {
  const user = await newUser();
  for (const [field, query] of [
    ['status', 'status=void'],
    ['status', 'status=sent&status=paid'],
    ['client_id', 'client_id=1'],
    ['limit', 'limit=0'],
    ['limit', 'limit=101'],
    ['limit', 'limit=ten'],
    ['limit', 'limit=1e1'],
    ['extra', 'extra=1'],
    ['offset', 'offset=-1'],
    ['offset', 'offset=99999999999999999999'],
  ] as const) {
    assertInvalid(await user('GET', `/invoices?${query}`), field);
  }
});

test("other users' invoices and clients are out of reach", async () => {
  const owner = await newUser();
  const other = await newUser();
  const client = await newClient(owner);
  const invoice = await newInvoice(owner, client);

  assert.equal((await other('GET', `/invoices/${invoice.id}`)).status, 404);
  assert.equal((await other('PATCH', `/invoices/${invoice.id}`, { status: 'paid' })).status, 404);
  assert.deepEqual((await other('GET', '/invoices')).body.invoices, []);
  assert.equal((await other('GET', `/invoices?client_id=${client.id}`)).body.total_count, 0);
  assertInvalid(await other('POST', '/invoices', { client_id: client.id, line_items: lineItems }), 'client_id');
  assert.deepEqual((await owner('GET', `/invoices/${invoice.id}`)).body, invoice);
  assert.equal((await owner('GET', '/invoices/not-an-id')).status, 404);
});
