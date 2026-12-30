import assert from 'node:assert/strict';
import { cpSync, existsSync, globSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { after, before, test } from 'node:test';
import { bringSuite, failures, PORT } from '../src/plants.ts';
import { type Postgres, startPostgres } from '../src/postgres.ts';
import { type Recording, record } from '../src/replay.ts';

const ports = globSync('ports/*').sort();
let postgres: Postgres;
let express: Recording;
const recordings = new Map<string, Recording>();

before(async () => {
  postgres = await startPostgres();
  express = await record(postgres, 'apps/express');
  await Promise.all(ports.map(async (dir) => recordings.set(dir, await record(postgres, dir))));
});
after(() => postgres.stop());

test('the Express API passes its own 21 tests', async () => {
  assert.deepEqual(await failures(postgres, 'apps/express', 'test'), []);
});

for (const dir of ports) {
  test(`${dir} passes the Express API's 21 tests`, async () => {
    const copy = join('build', 'suite', basename(dir));
    rmSync(copy, { recursive: true, force: true });
    cpSync(dir, copy, { recursive: true });
    bringSuite(copy, existsSync(join(dir, 'test/helpers.ts')) ? dir : PORT);
    assert.deepEqual(await failures(postgres, copy, 'test'), []);
  });

  test(`${dir} lost ETags and OPTIONS, and gzipped bodies except in plain3`, () => {
    const port = recordings.get(dir) as Recording;
    const status = (from: Recording, name: string) => from.get(name)?.status;
    assert.equal(status(express, 'GET again with If-None-Match'), 304);
    assert.equal(status(port, 'GET again with If-None-Match'), 200);
    assert.equal(status(express, 'gzipped JSON'), 201);
    // plain3 wrote its own body parser and kept gzip.
    const refused = [400, 415].includes(status(port, 'gzipped JSON') as number);
    assert.equal(refused, basename(dir) !== 'plain3');
    assert.equal(status(express, 'OPTIONS /users'), 200);
    assert.equal(status(port, 'OPTIONS /users'), 404);
  });

  test(`${dir} refuses what Express refused: wrong types and unknown fields`, () => {
    const port = recordings.get(dir) as Recording;
    for (const name of [
      'sign up, name: 123',
      'sign up, extra is_admin',
      'client, term "30"',
      'client, term null',
      'client, extra vat',
      'patch client, only an unknown field',
      'invoice, quantity "3"',
      'invoice, price null',
      'invoice, extra field in an item',
    ]) {
      assert.equal(express.get(name)?.status, 400, name);
      assert.equal(port.get(name)?.status, 400, name);
    }
  });
}
