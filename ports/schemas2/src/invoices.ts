import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { errorResponses, HttpError } from './errors.ts';
import { atLeastOneField, date, idParams, notes, text, uuid } from './validation.ts';

const MAX_INT4 = 2 ** 31 - 1;

const status = { type: 'string', enum: ['draft', 'sent', 'paid'] } as const;

const lineItem = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'quantity', 'unit_price_cents'],
  properties: {
    description: text(1000),
    quantity: { type: 'integer', minimum: 1, maximum: MAX_INT4 },
    unit_price_cents: { type: 'integer', minimum: 0, maximum: MAX_INT4 },
  },
} as const;

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['client_id', 'line_items'],
  properties: {
    client_id: uuid('Must be a client id'),
    due_date: { ...date, nullable: true },
    notes,
    line_items: {
      type: 'array',
      minItems: 1,
      maxItems: 500,
      items: lineItem,
      messages: { minItems: 'Must have at least one line item' },
    },
  },
} as const;

const updateBody = {
  type: 'object',
  additionalProperties: false,
  ...atLeastOneField,
  properties: { due_date: date, notes, status },
} as const;

const wholeNumber = { type: 'integer', messages: { type: 'Must be a whole number' } } as const;

const listQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status,
    client_id: uuid('Must be a client id'),
    limit: { ...wholeNumber, minimum: 1, maximum: 100, default: 50 },
    offset: { ...wholeNumber, minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
  },
} as const;

/** Query values arrive as strings. Converts plain digits only, unlike Ajv's coercion, which takes `1e1`. */
async function parsePaging(request: FastifyRequest) {
  const query = request.query as Record<string, unknown>;
  for (const name of ['limit', 'offset']) {
    const value = query[name];
    if (typeof value === 'string' && /^\d+$/.test(value)) query[name] = Number(value);
  }
}

const invoiceFields = {
  id: { type: 'string' },
  status: { type: 'string' },
  due_date: { type: 'string' },
  notes: { type: 'string', nullable: true },
  created_at: { type: 'string', format: 'date-time' },
  updated_at: { type: 'string', format: 'date-time' },
  client: {
    type: 'object',
    required: ['id', 'name', 'email', 'phone', 'postcode'],
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      email: { type: 'string' },
      phone: { type: 'string' },
      postcode: { type: 'string' },
    },
  },
  total_cents: { type: 'integer' },
} as const;

const invoiceSummary = {
  type: 'object',
  required: ['id', 'status', 'due_date', 'notes', 'created_at', 'updated_at', 'client', 'total_cents'],
  properties: invoiceFields,
} as const;

const invoiceResponse = {
  type: 'object',
  required: [...invoiceSummary.required, 'line_items'],
  properties: {
    ...invoiceFields,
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

export const invoiceRoutes =
  (pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs =>
  async (app) => {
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

    const createSchema = { body: createBody, response: { 201: invoiceResponse, ...errorResponses } } as const;
    app.post('/', { schema: createSchema }, async (request, reply) => {
      const { body } = request;
      const userId = request.user.id;
      // A limit on the sum across items, which JSON Schema cannot express.
      const total = body.line_items.reduce((sum, item) => sum + item.quantity * item.unit_price_cents, 0);
      if (total > Number.MAX_SAFE_INTEGER) {
        throw new HttpError(400, 'Validation failed', [{ field: 'line_items', message: 'Invoice total is too large' }]);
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
          body.notes,
          body.line_items.map((item) => item.description),
          body.line_items.map((item) => item.quantity),
          body.line_items.map((item) => item.unit_price_cents),
        ],
      );
      if (!rows[0]) {
        throw new HttpError(400, 'Validation failed', [{ field: 'client_id', message: 'Client not found' }]);
      }
      reply.code(201);
      return findInvoice(rows[0].invoice_id, userId);
    });

    const listSchema = { querystring: listQuery, response: { 200: invoiceListResponse, ...errorResponses } } as const;
    app.get('/', { schema: listSchema, preValidation: parsePaging }, async (request) => {
      const { query } = request;
      const where = `
        WHERE i.user_id = $1
          AND ($2::text IS NULL OR i.status = $2)
          AND ($3::uuid IS NULL OR i.client_id = $3)`;
      const filters = [request.user.id, query.status, query.client_id];
      const [page, count] = await Promise.all([
        pool.query(`${SELECT_INVOICES} ${where} ORDER BY i.created_at DESC, i.id DESC LIMIT $4 OFFSET $5`, [
          ...filters,
          query.limit,
          query.offset,
        ]),
        pool.query(`SELECT count(*) FROM invoices i ${where}`, filters),
      ]);
      return {
        invoices: page.rows,
        total_count: count.rows[0].count,
        limit: query.limit,
        offset: query.offset,
      };
    });

    const readSchema = { params, response: { 200: invoiceResponse, ...errorResponses } } as const;
    app.get('/:id', { schema: readSchema }, async (request) => findInvoice(request.params.id, request.user.id));

    app.patch('/:id', { schema: { ...readSchema, body: updateBody } }, async (request) => {
      const { id } = request.params;
      await updateOwned(pool, 'invoices', id, request.user.id, request.body);
      return findInvoice(id, request.user.id);
    });
  };
