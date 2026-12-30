import { createApp } from './app.ts';
import { createPool } from './db.ts';
import { databaseUrl, port } from './env.ts';

const pool = createPool(databaseUrl());
const listenPort = port();

const app = createApp(pool);
app.addHook('onClose', () => pool.end());

// An empty host listens on every interface, IPv4 and IPv6. Fastify's default is localhost only.
await app.listen({ port: listenPort, host: '' });
console.log(`Listening on port ${listenPort}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
