import { createApp } from './app.ts';
import { createPool } from './db.ts';
import { databaseUrl, port } from './env.ts';

const pool = createPool(databaseUrl());
const listenPort = port();

const app = createApp(pool);
// An empty host listens on every interface, IPv6 included where available; Fastify's default is localhost only.
await app.listen({ port: listenPort, host: '' });
console.log(`Listening on port ${listenPort}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().finally(() => pool.end());
  });
}
