# Invoicing API

Node 24, Fastify 5 and Postgres. Node runs the TypeScript directly; there is no build step.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/invoicing   # must exist
npm run db:schema   # creates the tables from schema.sql
npm start           # PORT defaults to 3000
```

`npm test` creates temporary databases on the server in `DATABASE_URL` (default
`postgres://postgres:postgres@localhost:5432/postgres`) and drops them afterwards.
`npm run typecheck` checks the types.

## Requests

Send JSON, and `Authorization: Bearer <token>` on everything except sign-up and sign-in.

| Endpoint | Fields (`?` = optional) |
| --- | --- |
| `POST /users` | `email`, `password` (8+ characters), `name` |
| `POST /sessions` | `email`, `password`; returns `token` and `expires_at` (30 days) |
| `GET /me` | |
| `POST /clients` | `name`, `email`, `phone`, `postcode`, `notes?`, `payment_term_days?` (30) |
| `GET /clients`, `GET /clients/:id` | |
| `PATCH /clients/:id` | any of the client fields |
| `POST /invoices` | `client_id`, `line_items` (`description`, `quantity`, `unit_price_cents`), `due_date?`, `notes?` |
| `GET /invoices` | query: `status?`, `client_id?`, `limit?` (50, max 100), `offset?` |
| `GET /invoices/:id` | |
| `PATCH /invoices/:id` | any of `due_date`, `notes`, `status` (`draft`, `sent`, `paid`) |

- Dates are `YYYY-MM-DD`. Without a `due_date`, an invoice is due today (UTC) plus the client's payment term.
- Quantities and prices are whole numbers. Status can move in any direction.
- Unknown fields are refused rather than ignored.
- The invoice list leaves out line items and includes `total_count`, the number of matches across all pages.

## Errors

```json
{ "error": { "message": "Validation failed", "details": [{ "field": "email", "message": "Must be a valid email address" }] } }
```

`400` invalid input, `401` missing or bad token or credentials, `404` not found or not yours,
`409` email already registered, `413` body too large, `415` compressed body.
