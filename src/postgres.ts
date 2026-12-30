import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

/** A port nobody is listening on. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

export type Postgres = {
  /** The connection string for one database on this server. */
  url(database: string): string;
  admin(sql: string): Promise<pg.QueryResult>;
  stop(): Promise<void>;
};

/** DATABASE_URL's server when it is set (CI's service container), else Postgres 18.7 from npm. */
export async function startPostgres(): Promise<Postgres> {
  let base = process.env.DATABASE_URL;
  let stop = async () => {};
  if (!base) {
    const databaseDir = await mkdtemp(join(tmpdir(), 'fastify-vs-express-'));
    const port = await freePort();
    const server = new EmbeddedPostgres({
      databaseDir,
      port,
      user: 'postgres',
      password: 'postgres',
      persistent: true,
      onLog() {},
      onError() {},
    });
    await server.initialise();
    await server.start();
    base = `postgres://postgres:postgres@localhost:${port}/postgres`;
    stop = async () => {
      await server.stop();
      await rm(databaseDir, { recursive: true, force: true });
    };
  }
  const url = (database: string) => Object.assign(new URL(base), { pathname: `/${database}` }).href;
  return {
    url,
    stop,
    async admin(sql) {
      const client = new pg.Client({ connectionString: url('postgres') });
      await client.connect();
      try {
        return await client.query(sql);
      } finally {
        await client.end();
      }
    },
  };
}
