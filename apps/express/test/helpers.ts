import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after } from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { applySchema, createPool } from '../src/db.ts';

const SERVER_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';

async function admin(sql: string) {
  const client = new pg.Client({ connectionString: SERVER_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export type Response = { status: number; headers: Headers; body: any };
export type Request = (method: string, path: string, body?: unknown) => Promise<Response>;

/** Runs the API against a new, empty database that is dropped when the test file ends. */
export async function startApi() {
  const database = `invoicing_test_${randomUUID().replaceAll('-', '')}`;
  await admin(`CREATE DATABASE ${database}`);
  const url = new URL(SERVER_URL);
  url.pathname = `/${database}`;
  const pool = createPool(url.href);
  after(async () => {
    await pool.end();
    await admin(`DROP DATABASE ${database} WITH (FORCE)`);
  });
  await applySchema(pool);

  const server = createApp(pool).listen(0);
  await once(server, 'listening');
  after(() => {
    server.close();
    server.closeAllConnections();
  });
  const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;

  async function send(path: string, init: RequestInit): Promise<Response> {
    const res = await fetch(baseUrl + path, init);
    return { status: res.status, headers: res.headers, body: await res.json() };
  }

  const as =
    (token?: string): Request =>
    (method, path, body) =>
      send(path, {
        method,
        headers: {
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });

  /** Signs up and signs in a new user, and returns a request function that acts as them. */
  async function newUser(): Promise<Request> {
    const credentials = { email: `${randomUUID()}@example.com`, password: 'correct horse' };
    assert.equal((await as()('POST', '/users', { ...credentials, name: 'Test User' })).status, 201);
    const session = await as()('POST', '/sessions', credentials);
    assert.equal(session.status, 201);
    return as(session.body.token);
  }

  return { pool, send, as, newUser };
}

export const clientInput = {
  name: 'Acme Ltd',
  email: 'billing@acme.example',
  phone: '+44 20 7946 0000',
  postcode: 'SW1A 1AA',
};

export function assertInvalid(res: Response, ...fields: string[]) {
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.deepEqual(res.body.error.details.map((d: { field: string }) => d.field).sort(), fields.sort());
}
