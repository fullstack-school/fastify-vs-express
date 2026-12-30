import { createApp } from './app.ts';
import { createPool } from './db.ts';
import { databaseUrl, port } from './env.ts';

const pool = createPool(databaseUrl());
const listenPort = port();

const app = createApp(pool);
// An empty host means every interface, over IPv6 as well if there is any. Fastify defaults to localhost only.
await app.listen({ port: listenPort, host: '' });
console.log(`Listening on port ${listenPort}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}
