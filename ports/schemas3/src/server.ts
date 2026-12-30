import { createApp } from './app.ts';
import { createPool } from './db.ts';
import { databaseUrl, port } from './env.ts';

const pool = createPool(databaseUrl());
const listenPort = port();

const app = createApp(pool);
// Fastify listens on localhost only by default; '::' accepts IPv4 and IPv6 on every interface.
await app.listen({ port: listenPort, host: '::' });
console.log(`Listening on port ${listenPort}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}
