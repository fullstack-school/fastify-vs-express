import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort, type Postgres } from './postgres.ts';

export type Sent = { json?: unknown; raw?: string | Buffer; headers?: Record<string, string> };
export type Answer = { status: number; headers: Record<string, string>; body: unknown };

/** One request on its own connection, with nothing added that the caller didn't ask for. */
export function send(port: number, method: string, path: string, sent: Sent = {}): Promise<Answer> {
  const body = sent.json === undefined ? sent.raw : JSON.stringify(sent.json);
  const headers: Record<string, string | number> = {
    ...(sent.json !== undefined && { 'content-type': 'application/json' }),
    ...(body !== undefined && { 'content-length': Buffer.byteLength(body) }),
    ...sent.headers,
  };
  return new Promise((resolve, reject) => {
    const req = request({ port, method, path, headers, agent: false }, async (res) => {
      let text = '';
      for await (const chunk of res.setEncoding('utf8')) text += chunk;
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {}
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers as Record<string, string>,
        body: parsed,
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.on('error', reject);
    req.end(body);
  });
}

export type App = { port: number; stop(): Promise<void> };

/** Starts the app in `dir` as its own process, on a new database with its schema applied. */
export async function startApp(postgres: Postgres, dir: string): Promise<App> {
  const database = `app_${randomUUID().replaceAll('-', '')}`;
  await postgres.admin(`create database ${database}`);
  const port = await freePort();
  const env = {
    ...process.env,
    DATABASE_URL: postgres.url(database),
    PORT: String(port),
    NODE_ENV: 'production',
  };
  const run = (file: string) => spawn(process.execPath, [file], { cwd: dir, env, stdio: 'ignore' });
  const [code] = await once(run('src/apply-schema.ts'), 'exit');
  if (code !== 0) throw new Error(`${dir}: the schema did not apply`);
  const server = run('src/server.ts');
  for (let tries = 0; ; tries++) {
    try {
      await send(port, 'GET', '/ready');
      break;
    } catch (err) {
      if (tries > 400 || server.exitCode !== null) throw err;
      await sleep(25);
    }
  }
  // Another process can take the port first. Then this server has exited and the answer was not its own.
  await sleep(50);
  if (server.exitCode !== null) throw new Error(`${dir}: exited, port ${port} was taken`);
  return {
    port,
    async stop() {
      if (server.exitCode === null) {
        const exited = once(server, 'exit');
        server.kill('SIGKILL');
        await exited;
      }
      await postgres.admin(`drop database ${database} with (force)`);
    },
  };
}
