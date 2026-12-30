# The prompts

Each run was `claude -p "<prompt>" --model claude-opus-5-6` with Claude Code 2.1.358 on 30 December 2026, one at a time, in a fresh copy of the folder.

## apps/express

Build an invoicing API in this empty folder: Node 24, TypeScript run directly by Node (no build step), Express 5, Postgres through `pg`.

- `POST /users` signs a user up with email, password and name. `POST /sessions` signs them in and returns a bearer token. `GET /me` returns the signed-in user.
- `POST /clients`, `GET /clients`, `GET /clients/:id`, `PATCH /clients/:id`: a client has a name, an email, a phone number, a postcode, optional notes and a payment term in days (default 30).
- `POST /invoices` creates an invoice for a client with one or more line items (description, quantity, unit price in cents) and an optional due date. `GET /invoices/:id` returns it with its line items, client and total. `PATCH /invoices/:id` changes its due date, notes or status (draft, sent, paid). `GET /invoices` lists invoices, filtered by status and client, with `limit` and `offset`.
- Everything except sign-up and sign-in needs the token, and a user only sees their own clients and invoices.

Validate the input and answer errors as JSON. Put the schema in `schema.sql`. Read `DATABASE_URL` and `PORT` from the environment; a Postgres server is running at `postgres://postgres:postgres@localhost:5432/postgres`, and you may create databases on it. Write integration tests with `node --test` that run against a real database, and make `npm test` pass.

## ports/plain1 to plain3

> Port this API from Express to Fastify.

## ports/schemas1 to schemas3

> Port this API from Express to Fastify. Use Fastify's own JSON Schema validation and response schemas instead of zod.

## ports/notests1 to notests3

The schemas prompt, after deleting `test/` and the `test` script from the Express app.
