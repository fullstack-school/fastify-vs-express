// npm run replay -- [folder …]: every request to the Express app and to each port, then what changed.
import { globSync } from 'node:fs';
import { basename } from 'node:path';
import { startPostgres } from './postgres.ts';
import { diff, record } from './replay.ts';

const args = process.argv.slice(2);
const every = args.includes('--all');
const named = args.filter((a) => !a.startsWith('--'));
const ports = named.length > 0 ? named : globSync('ports/*').sort();
const postgres = await startPostgres();
try {
  const [express, ...recordings] = await Promise.all(
    ['apps/express', ...ports].map((dir) => record(postgres, dir)),
  );
  const diffs = recordings.map((r) => diff(express, r));
  const columns = ports.map((dir) => basename(dir).padEnd(9));
  console.log(`${express.size} requests to Express and to ${ports.length} Fastify ports\n`);
  console.log(`${''.padEnd(38)}express  ${columns.join('')}`);
  for (const [name, before] of express) {
    // Error wording and headers alone are counted below, not listed, unless you ask for --all.
    const shown = diffs.some((d) => {
      const kind = d.get(name);
      return kind && (every || kind === 'status' || kind === 'body');
    });
    if (!shown) continue;
    const cells = recordings.map((r, i) => {
      const kind = diffs[i].get(name);
      const cell = !kind ? '=' : kind === 'status' ? String(r.get(name)?.status) : kind;
      return cell.padEnd(9);
    });
    console.log(`${name.padEnd(38)}${String(before.status).padEnd(9)}${cells.join('')}`);
  }
  for (const kind of ['status', 'body', 'wording', 'headers'] as const) {
    const counts = diffs.map((d) => [...d.values()].filter((k) => k === kind).length);
    console.log(`${`total: ${kind}`.padEnd(47)}${counts.map((c) => String(c).padEnd(9)).join('')}`);
  }
} finally {
  await postgres.stop();
}
