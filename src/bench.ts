// npm run bench: requests per second for one route with nothing behind it, then for the invoicing API with
// Postgres behind it. One server runs at a time. BENCH_SECONDS (8) and BENCH_ROUNDS (3) per server and route.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, release } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import autocannon from 'autocannon';
import { type App, send, startApp } from './app.ts';
import { edited } from './plants.ts';
import { freePort, startPostgres } from './postgres.ts';

const seconds = Number(process.env.BENCH_SECONDS ?? 8);
const rounds = Number(process.env.BENCH_ROUNDS ?? 3);
const connections = 50;

// The agent's Express app with one line added, to see what hashing an ETag for every response costs.
const line = "app.disable('x-powered-by');";
const noEtag = edited('apps/express', 'express-no-etag', [
  'src/app.ts',
  line,
  `${line}\n  app.disable('etag');`,
]);

const bare = ['express', 'express-no-etag', 'fastify'];
const apis = {
  express: 'apps/express',
  'express-no-etag': noEtag,
  'fastify, zod kept (plain1)': 'ports/plain1',
  'fastify, its own schemas (schemas1)': 'ports/schemas1',
};

const postgres = await startPostgres();
type Sample = { server: string; route: string; round: number; rps: number; p99: number };
const samples: Sample[] = [];

async function load(port: number, path: string, headers: Record<string, string>) {
  const options = { url: `http://localhost:${port}${path}`, connections, headers };
  await autocannon({ ...options, duration: 2 }); // warm-up, not counted
  const result = await autocannon({ ...options, duration: seconds });
  if (result.non2xx || result.errors) {
    throw new Error(`${path}: ${result.non2xx} non-2xx answers, ${result.errors} errors`);
  }
  return { rps: Math.round(result.requests.average), p99: result.latency.p99 };
}

function keep(sample: Sample) {
  samples.push(sample);
  const { round, server, route, rps, p99 } = sample;
  console.log(
    `round ${round}  ${route.padEnd(18)} ${server.padEnd(36)} ${rps} req/s  p99 ${p99} ms`,
  );
}

async function startBare(kind: string): Promise<App> {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), NODE_ENV: 'production' };
  const server = spawn(process.execPath, ['src/bare.ts', kind], { env, stdio: 'inherit' });
  while (!(await send(port, 'GET', '/').catch(() => null))) await sleep(25);
  return {
    port,
    async stop() {
      server.kill();
      await once(server, 'exit');
    },
  };
}

/** Signs up a user with one client and 60 invoices of three lines each. */
async function seed(port: number) {
  const post = async (path: string, json: unknown, headers = {}) => {
    const answer = await send(port, 'POST', path, { json, headers });
    if (answer.status !== 201) throw new Error(`seed ${path}: ${answer.status}`);
    return answer.body as { id: string; token: string };
  };
  const login = { email: 'bench@example.com', password: 'correct horse' };
  await post('/users', { ...login, name: 'Bench' });
  const headers = { authorization: `Bearer ${(await post('/sessions', login)).token}` };
  const client = await post(
    '/clients',
    { name: 'Acme', email: 'a@acme.example', phone: '+44 20 7946 0000', postcode: 'SW1A 1AA' },
    headers,
  );
  const line_items = ['Design', 'Build', 'Hosting'].map((description, i) => ({
    description,
    quantity: i + 1,
    unit_price_cents: 12_500,
  }));
  let id = '';
  for (let i = 0; i < 60; i++) {
    ({ id } = await post('/invoices', { client_id: client.id, line_items }, headers));
  }
  return { headers, id };
}

const inOrder = <T>(items: T[], round: number) => (round % 2 ? items : items.toReversed());
try {
  for (let round = 1; round <= rounds; round++) {
    for (const server of inOrder(bare, round)) {
      const app = await startBare(server);
      keep({ server, route: 'bare', round, ...(await load(app.port, '/', {})) });
      await app.stop();
    }
    for (const [server, dir] of inOrder(Object.entries(apis), round)) {
      const app = await startApp(postgres, dir);
      const { headers, id } = await seed(app.port);
      for (const [route, path] of [
        ['one invoice', `/invoices/${id}`],
        ['list of 50', '/invoices?limit=50'],
      ]) {
        keep({ server, route, round, ...(await load(app.port, path, headers)) });
      }
      await app.stop();
    }
  }
  const { rows } = await postgres.admin('show server_version');
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1];
  const summary: Record<
    string,
    Record<string, { rps: number; p99: number; vsExpress: number }>
  > = {};
  for (const { route, server } of samples) {
    const of = (name: string) => samples.filter((s) => s.route === route && s.server === name);
    const rps = median(of(server).map((s) => s.rps));
    summary[route] ??= {};
    summary[route][server] = {
      rps,
      p99: median(of(server).map((s) => s.p99)),
      vsExpress: Number((rps / median(of('express').map((s) => s.rps))).toFixed(2)),
    };
  }
  const machine = {
    date: new Date().toISOString(),
    cpu: cpus()[0].model,
    vcpus: availableParallelism(),
    kernel: release(),
    image: process.env.ImageVersion
      ? `${process.env.ImageOS} ${process.env.ImageVersion}`
      : 'local',
    node: process.version,
    postgres: rows[0].server_version,
    connections,
    seconds,
    rounds,
  };
  mkdirSync('results', { recursive: true });
  writeFileSync(
    'results/bench.json',
    `${JSON.stringify({ machine, summary, samples }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ machine, summary }, null, 2));
} finally {
  await postgres.stop();
}
