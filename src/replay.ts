import { type Answer, startApp } from './app.ts';
import type { Postgres } from './postgres.ts';
import { sendAll } from './requests.ts';

export type Recording = Map<string, Answer>;

/** Headers a client can depend on. The rest (date, connection) differ between any two servers. */
const HEADERS = ['content-type', 'www-authenticate', 'allow', 'etag'];

/** Ids, times and tokens change on every run, so each becomes a placeholder. */
function steady(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => {
        if (!ids.has(id)) ids.set(id, `<id ${ids.size + 1}>`);
        return ids.get(id) as string;
      })
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
      .replace(/^[\w-]{43}$/, '<token>');
  }
  if (Array.isArray(value)) return value.map((v) => steady(v, ids));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, steady(v, ids)]));
  }
  return value;
}

/** Starts the app in `dir` on an empty database and records its answer to every request. */
export async function record(postgres: Postgres, dir: string): Promise<Recording> {
  const app = await startApp(postgres, dir);
  try {
    const recording: Recording = new Map();
    await sendAll(app.port, (name, { status, headers, body }) => {
      const kept = HEADERS.filter((h) => headers[h] !== undefined);
      recording.set(name, {
        status,
        headers: Object.fromEntries(kept.map((h) => [h, h === 'etag' ? '<etag>' : headers[h]])),
        body,
      });
    });
    // Named after the last request: a server creates more or fewer rows depending on what it accepts.
    for (const answer of recording.values()) answer.body = steady(answer.body, new Map());
    return recording;
  } finally {
    await app.stop();
  }
}

export type Change = 'same' | 'status' | 'body' | 'headers' | 'wording';

const badFields = (answer: Answer) => {
  const { error } = answer.body as { error?: { details?: { field: string }[] } };
  return (error?.details ?? []).map((d) => d.field).sort();
};

/** How an answer differs. `wording` is an error with the same status and fields but other text. */
export function change(before: Answer, after: Answer): Change {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (before.status !== after.status) return 'status';
  if (!same(before.body, after.body)) {
    const wording = before.status >= 400 && same(badFields(before), badFields(after));
    return wording ? 'wording' : 'body';
  }
  return same(before.headers, after.headers) ? 'same' : 'headers';
}

/** What changed between two recordings, by request. Requests with the same answer are left out. */
export function diff(before: Recording, after: Recording): Map<string, Change> {
  const changes = new Map<string, Change>();
  for (const [name, answer] of before) {
    const kind = change(answer, after.get(name) as Answer);
    if (kind !== 'same') changes.set(name, kind);
  }
  return changes;
}
