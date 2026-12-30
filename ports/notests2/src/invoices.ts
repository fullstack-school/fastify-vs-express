import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { HttpError } from './errors.ts';
import { errorResponses, id, nullableString, timestamp } from './responses.ts';
import { atLeastOneField, blankToNull, clientId, date, idParams, notes, nullableDate, text } from './validation.ts';

const MAX_INT4 = 2 ** 31 - 1;

const status = { type: 'string', enum: ['draft', 'sent', 'paid'] } as const;

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['client_id', 'line_items'],
  properties: {
    client_id: clientId,
    due_date: nullableDate,
    notes,
    line_items: {
      type: 'array',
      minItems: 1,
      maxItems: 500,
      errorMessage: { minItems: 'Must have at least one line item' },
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'quantity', 'unit_price_cents'],
        properties: {
          description: text(1000),
          quantity: { type: 'integer', minimum: 1, maximum: MAX_INT4 },
          unit_price_cents: { type: 'integer', minimum: 0, maximum: MAX_INT4 },
        },
      },
    },
  },
} as const;

const updateBody = {
  type: 'object',
  additionalProperties: false,
  properties: { due_date: date, notes, status },
  ...atLeastOneField,
} as const;

// Query values arrive as strings and type coercion is off, so numbers are matched as digits.
const listQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status,
    client_id: clientId,
    limit: {
      type: 'string',
      pattern: '^0*(?:[1-9]\\d?|100)$',
      default: '50',
      errorMessage: { pattern: 'Must be a whole number from 1 to 100' },
    },
    offset: {
      type: 'string',
      pattern: '^0*\\d{1,15}$',
      default: '0',
      errorMessage: { pattern: 'Must be a whole number of at most 15 digits' },
    },
  },
} as const;

const invoiceSummary = {
  type: 'object',
  required: ['id', 'status', 'due_date', 'notes', 'created_at', 'updated_at', 'client', 'total_cents'],
  properties: {
    id,
    status,
    due_date: { type: 'string', format: 'date' },
    notes: nullableString,
    created_at: timestamp,
    updated_at: timestamp,
    client: {
      type: 'object',
      required: ['id', 'name', 'email', 'phone', 'postcode'],
      properties: {
        id,
        name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        postcode: { type: 'string' },
      },
    },
    total_cents: { type: 'integer' },
  },
} as const;

const invoiceResponse = {
  type: 'object',
  required: [...invoiceSummary.required, 'line_items'],
  properties: {
    ...invoiceSummary.properties,
    line_items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['description', 'quantity', 'unit_price_cents', 'total_cents'],
        properties: {
          description: { type: 'string' },
          quantity: { type: 'integer' },
          unit_price_cents: { type: 'integer' },
          total_cents: { type: 'integer' },
        },
      },
    },
  },
} as const;

const invoiceListResponse = {
  type: 'object',
  required: ['invoices', 'total_count', 'limit', 'offset'],
  properties: {
    invoices: { type: 'array', items: invoiceSummary },
    total_count: { type: 'integer' },
    limit: { type: 'integer' },
    offset: { type: 'integer' },
  },
} as const;

const params = idParams('Invoice');

const SELECT_INVOICES = `
  SELECT i.id, i.status, i.due_date, i.notes, i.created_at, i.updated_at,
    json_build_object(
      'id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone, 'postcode', c.postcode
    ) AS client,
    (SELECT sum(l.quantity::bigint * l.unit_price_cents)::bigint
     FROM invoice_line_items l WHERE l.invoice_id = i.id) AS total_cents
  FROM invoices i JOIN clients c ON c.id = i.client_id`;

/** Must be registered behind `requireUser`. */
export function invoiceRoutes(pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs {
  async function findInvoice(id: string, userId: string) {
    const { rows } = await pool.query(`${SELECT_INVOICES} WHERE i.id = $1 AND i.user_id = $2`, [id, userId]);
    if (!rows[0]) throw new HttpError(404, 'Invoice not found');
    const items = await pool.query(
      `SELECT description, quantity, unit_price_cents, quantity::bigint * unit_price_cents AS total_cents
       FROM invoice_line_items WHERE invoice_id = $1 ORDER BY position`,
      [id],
    );
    return { ...rows[0], line_items: items.rows };
  }

  return async (app) => {
    app.post(
      '/',
      { schema: { body: createBody, response: { 201: invoiceResponse, ...errorResponses } } },
      async (req, reply) => {
        const { body } = req;
        const userId = req.user.id;
        // JSON Schema cannot check a sum across items.
        const total = body.line_items.reduce((sum, item) => sum + item.quantity * item.unit_price_cents, 0);
        if (total > Number.MAX_SAFE_INTEGER) {
          throw new HttpError(400, 'Validation failed', [
            { field: 'line_items', message: 'Invoice total is too large' },
          ]);
        }
        // One statement, so the invoice and its line items are saved together or not at all.
        // It inserts nothing if the client does not exist or belongs to someone else.
        const { rows } = await pool.query(
          `WITH invoice AS (
             INSERT INTO invoices (user_id, client_id, due_date, notes)
             SELECT user_id, id, coalesce($3::date, (now() AT TIME ZONE 'UTC')::date + payment_term_days), $4
             FROM clients WHERE id = $1 AND user_id = $2
             RETURNING id
           )
           INSERT INTO invoice_line_items (invoice_id, position, description, quantity, unit_price_cents)
           SELECT invoice.id, item.position, item.description, item.quantity, item.unit_price_cents
           FROM invoice, unnest($5::text[], $6::integer[], $7::integer[])
             WITH ORDINALITY AS item (description, quantity, unit_price_cents, position)
           RETURNING invoice_id`,
          [
            body.client_id,
            userId,
            body.due_date,
            blankToNull(body.notes),
            body.line_items.map((item) => item.description),
            body.line_items.map((item) => item.quantity),
            body.line_items.map((item) => item.unit_price_cents),
          ],
        );
        if (!rows[0]) {
          throw new HttpError(400, 'Validation failed', [{ field: 'client_id', message: 'Client not found' }]);
        }
        return reply.code(201).send(await findInvoice(rows[0].invoice_id, userId));
      },
    );

    app.get(
      '/',
      { schema: { querystring: listQuery, response: { 200: invoiceListResponse, ...errorResponses } } },
      async (req) => {
        const limit = Number(req.query.limit);
        const offset = Number(req.query.offset);
        const where = `
          WHERE i.user_id = $1
            AND ($2::text IS NULL OR i.status = $2)
            AND ($3::uuid IS NULL OR i.client_id = $3)`;
        const filters = [req.user.id, req.query.status, req.query.client_id];
        const [page, count] = await Promise.all([
          pool.query(`${SELECT_INVOICES} ${where} ORDER BY i.created_at DESC, i.id DESC LIMIT $4 OFFSET $5`, [
            ...filters,
            limit,
            offset,
          ]),
          pool.query(`SELECT count(*) FROM invoices i ${where}`, filters),
        ]);
        return { invoices: page.rows, total_count: count.rows[0].count, limit, offset };
      },
    );

    app.get('/:id', { schema: { params, response: { 200: invoiceResponse, ...errorResponses } } }, async (req) =>
      findInvoice(req.params.id, req.user.id),
    );

    app.patch(
      '/:id',
      { schema: { params, body: updateBody, response: { 200: invoiceResponse, ...errorResponses } } },
      async (req) => {
        const { id } = req.params;
        const changes = { ...req.body };
        if (changes.notes !== undefined) changes.notes = blankToNull(changes.notes);
        await updateOwned(pool, 'invoices', id, req.user.id, changes);
        return findInvoice(id, req.user.id);
      },
    );
  };
}
