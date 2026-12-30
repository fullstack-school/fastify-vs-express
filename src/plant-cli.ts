// npm run plant: each change planted in one port, then the agent's 21 tests, the same tests checking status
// codes only, and the replay. Counts are failing tests and changed requests.
import { outcome, PORT, plants } from './plants.ts';
import { startPostgres } from './postgres.ts';
import { record } from './replay.ts';

const postgres = await startPostgres();
try {
  const port = await record(postgres, PORT);
  console.log(`${'planted in the port'.padEnd(35)}21 tests  status only  replay`);
  const names = Object.keys(plants);
  // Two at a time: each already runs six test files and a server.
  for (let i = 0; i < names.length; i += 2) {
    const pair = names.slice(i, i + 2);
    const outcomes = await Promise.all(pair.map((name) => outcome(postgres, name, port)));
    for (const [j, { full, status, replay }] of outcomes.entries()) {
      const cell = (n: number) => (n === 0 ? '-' : String(n));
      console.log(
        `${pair[j].padEnd(35)}${cell(full.length).padEnd(10)}${cell(status.length).padEnd(13)}${cell(replay.size)}`,
      );
    }
  }
} finally {
  await postgres.stop();
}
