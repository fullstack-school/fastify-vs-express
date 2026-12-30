# fastify-vs-express

[![ci](https://github.com/fullstack-school/fastify-vs-express/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/fastify-vs-express/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/fastify-vs-express/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/fastify-vs-express)

One Express and Postgres API that Claude Code wrote, nine Fastify ports it made of that API, and a replay of 101 requests that shows what changed while all 21 tests passed.

<!-- run -->
```console
$ npm run -s replay -- ports/plain1 ports/schemas1
101 requests to Express and to 2 Fastify ports

                                      express  plain1   schemas1 
no token, unknown path under /clients 401      headers  404      
OPTIONS /users                        200      404      404      
empty JSON body                       400      body     body     
gzipped JSON                          201      415      400      
…
GET again with If-None-Match          304      200      200      
…
```

## What it shows

The article is [Fastify or Express? What a port changes while tests stay green](https://fullstack.school/fastify-vs-express/).

- Every port passes the Express API's 21 tests and still loses `ETag` with its 304s and automatic `OPTIONS`. Eight of the nine also refuse gzipped request bodies.
- No port coerces input or drops unknown fields: each one kept zod or switched those Fastify defaults off. `npm run plant` puts each default back in one port and counts who notices.
- Fastify's 2.03x lead on a bare route is 1.16x to 1.23x on one invoice from Postgres and 1.02x to 1.11x on a list of 50.

| Requests per second, 50 connections | Bare route | One invoice | List of 50 |
|---|---|---|---|
| Express 5.3.0 | 55,708 | 3,265 | 1,606 |
| Express, `etag` off | 70,312 | 3,402 | 1,652 |
| Fastify 5.12.10, zod kept | 113,192 | 3,777 | 1,638 |
| Fastify, its own schemas | (same) | 4,023 | 1,784 |

Measured on 30 December 2026 on GitHub's `ubuntu-24.04` runner (Intel Xeon 6975P-C, 4 vCPU), Node 24.22.3, Postgres 18.7 as a service container: the median of 3 rounds of 8 s, in [`results/bench.json`](results/bench.json).

## Run it

Needs Node 24.7 or later. Postgres 18.7 comes from the `embedded-postgres` package: no Docker. Set `DATABASE_URL` to use a server of your own.

```bash
git clone https://github.com/fullstack-school/fastify-vs-express.git && cd fastify-vs-express
npm install
npm run replay
```

`npm run replay -- --all` also lists the requests where only the error text or a header changed. `npm run plant` and `npm run bench` print the other two tables.

## Use it in your project

Register these two plugins before your routes to keep what Express did without being asked:

<!-- include: src/restore.ts#restore -->
```ts
import compress from '@fastify/compress';
import etag from '@fastify/etag';
import type { FastifyInstance } from 'fastify';

/** What Express did without being asked. Call it before you register any route. */
export function keepExpressExtras(app: FastifyInstance) {
  app.register(etag, { weak: true }); // ETag on every response, 304 for If-None-Match
  app.register(compress, { globalCompression: false }); // unpacks gzipped request bodies
}
```

For the replay, copy `src/app.ts` and `src/replay.ts`, then write your own `src/requests.ts`.

## How it works

| File | What it does |
|---|---|
| [`apps/express`](apps/express) | The API as Claude Code wrote it from [`apps/PROMPT.md`](apps/PROMPT.md) |
| [`ports`](ports) | The nine ports: `plain` kept zod, `schemas` moved to JSON Schema, `notests` did that with the tests removed |
| [`runs`](runs) | Each run's report, model, time and list price |
| [`src/requests.ts`](src/requests.ts) | The 101 requests |
| [`src/replay.ts`](src/replay.ts) | Records each server's answers and compares them |
| [`src/plants.ts`](src/plants.ts) | The 11 planted changes and the status-only copy of the suite |
| [`src/bench.ts`](src/bench.ts) | The benchmark, one server at a time |

## What the tests prove

- `test/ports.test.ts`: every port passes the original 21 tests, loses ETags and `OPTIONS`, loses gzip except in `plain3`, and refuses the wrong types and unknown fields Express refused.
- `test/plants.test.ts`: how many tests in the full suite, tests in the status-only copy and replayed requests notice each planted change. It also checks that `null` becomes a free invoice line, that a missing schema line drops a field, and that the two plugins restore the 304 and gzipped bodies.

## Limits

- One API, one model and one day. Claude Code 2.1.358 with Claude Opus 5.6 made every port on 30 December 2026. The Postgres server given to each run was down during `plain3`, which started its own.
- The load generator, Postgres and the server share the runner's 4 vCPUs. The ratios carry over better than the absolute numbers.
- The replay only finds what it asks about. It runs on the same machine, so it can't see a server that listens on localhost only.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/fastify-vs-express/issues).
