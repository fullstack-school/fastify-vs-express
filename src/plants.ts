import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Postgres } from './postgres.ts';
import { diff, type Recording, record } from './replay.ts';

/** The port each change is planted in, and the suite that came with the Express app. */
export const PORT = 'ports/schemas1';
const SUITE = 'apps/express/test';

type Edit = [file: string, from: string, to: string];
const validation = 'src/validation.ts';
const app = 'src/app.ts';
const clients = 'src/clients.ts';

/** Each one puts back a Fastify default, or leaves out one line of a schema. */
export const plants: Record<string, Edit[]> = {
  'as the agent left it': [],
  // Fastify's defaults for input
  'coerceTypes: "array"': [[validation, 'coerceTypes: false', "coerceTypes: 'array'"]],
  'removeAdditional: true': [[validation, 'removeAdditional: false', 'removeAdditional: true']],
  'allErrors: false': [[validation, 'allErrors: true', 'allErrors: false']],
  // Fastify's defaults for errors, routes and listening
  'no error handler of its own': [[app, 'app.setErrorHandler(errorHandler);', '']],
  'exact case and slashes': [
    [app, 'caseSensitive: false', 'caseSensitive: true'],
    [app, 'ignoreTrailingSlash: true', 'ignoreTrailingSlash: false'],
  ],
  'maxParamLength: 100': [[app, 'maxParamLength: 16_384', 'maxParamLength: 100']],
  'listen on localhost only': [['src/server.ts', "host: '::'", "host: 'localhost'"]],
  // One line wrong in a schema or a hook
  'token checked after the body': [[app, "addHook('onRequest'", "addHook('preHandler'"]],
  'PATCH schema allows extra fields': [
    [
      clients,
      "const updateBody = { type: 'object', additionalProperties: false,",
      "const updateBody = { type: 'object',",
    ],
  ],
  'response schema without a field': [
    [clients, "    payment_term_days: { type: 'integer' },\n    created_at", '    created_at'],
  ],
  'response schema without nullable': [
    [
      clients,
      "    notes: { type: 'string', nullable: true },\n    payment_term_days",
      "    notes: { type: 'string' },\n    payment_term_days",
    ],
  ],
};

/** Copies the port to build/, plants the edits and puts the Express app's own tests beside it. */
export function plant(name: string): string {
  const dir = join('build', 'plants', name.replace(/\W+/g, '-'));
  rmSync(dir, { recursive: true, force: true });
  cpSync(PORT, dir, { recursive: true });
  for (const [file, from, to] of plants[name]) {
    const text = readFileSync(join(dir, file), 'utf8');
    if (text.split(from).length !== 2) throw new Error(`${name}: ${file} has no single "${from}"`);
    writeFileSync(join(dir, file), text.replace(from, to));
  }
  bringSuite(dir, PORT);
  cpSync(join(dir, 'test'), join(dir, 'test-status'), { recursive: true });
  statusOnly(join(dir, 'test-status'));
  return dir;
}

/** Copies an app to build/ and changes one string in one file. */
export function edited(from: string, name: string, [file, text, to]: Edit): string {
  const dir = join('build', 'edited', name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(from, dir, { recursive: true });
  const source = readFileSync(join(dir, file), 'utf8');
  if (!source.includes(text)) throw new Error(`${from}/${file} has no "${text}"`);
  writeFileSync(join(dir, file), source.replace(text, to));
  return dir;
}

/** Puts the Express app's 21 tests in `dir`, with the helper of a port: it starts Fastify. */
export function bringSuite(dir: string, helperFrom: string) {
  rmSync(join(dir, 'test'), { recursive: true, force: true });
  cpSync(SUITE, join(dir, 'test'), { recursive: true });
  cpSync(join(helperFrom, 'test/helpers.ts'), join(dir, 'test/helpers.ts'));
}

// #region statusOnly
/** Turns the suite into one that checks status codes and never looks at a body. */
function statusOnly(dir: string) {
  writeFileSync(
    join(dir, 'assert-status.ts'),
    `import assert from 'node:assert/strict';
const isStatus = (value: unknown) => typeof value === 'number' && value >= 200 && value < 600;
const ignore = () => {};
export default Object.assign(ignore, {
  ok: ignore,
  match: ignore,
  deepEqual: ignore,
  equal(actual: unknown, expected: unknown) {
    if (isStatus(expected)) assert.equal(actual, expected);
  },
});
`,
  );
  for (const file of ['auth.test.ts', 'clients.test.ts', 'invoices.test.ts', 'helpers.ts']) {
    const text = readFileSync(join(dir, file), 'utf8')
      .replace("from 'node:assert/strict'", "from './assert-status.ts'")
      .replace(/^ *assert\.deepEqual\(res\.body\.error\.details.*\n/m, '');
    writeFileSync(join(dir, file), text);
  }
}
// #endregion

/** Runs one folder of tests and returns the names of the tests that failed. */
export async function failures(postgres: Postgres, dir: string, folder: string) {
  const child = spawn(
    process.execPath,
    ['--test', '--test-timeout=60000', '--test-reporter=tap', `${folder}/*.test.ts`],
    {
      cwd: dir,
      env: { ...process.env, DATABASE_URL: postgres.url('postgres'), NODE_TEST_CONTEXT: undefined },
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  let tap = '';
  child.stdout.on('data', (chunk) => {
    tap += chunk;
  });
  await once(child, 'close');
  if (!/^# tests 21$/m.test(tap)) throw new Error(`${dir}/${folder} did not run 21 tests:\n${tap}`);
  return [...tap.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]);
}

export type Outcome = { full: string[]; status: string[]; replay: Map<string, string> };

/** One planted change against the full suite, the status-only suite and the replay. */
export async function outcome(
  postgres: Postgres,
  name: string,
  port: Recording,
): Promise<Outcome & { recording: Recording }> {
  const dir = plant(name);
  const [full, status, recording] = await Promise.all([
    failures(postgres, dir, 'test'),
    failures(postgres, dir, 'test-status'),
    record(postgres, dir),
  ]);
  return { full, status, recording, replay: diff(port, recording) };
}
