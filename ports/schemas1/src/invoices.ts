import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { errorResponses, HttpError } from './errors.ts';
import { blankToNull, date, idParams, notes, text, uuid, type IdParams } from './validation.ts';

const MAX_INT4 = 2 ** 31 - 1;

type Status = 'draft' | 'sent' | 'paid';
const status = {
  type: 'string',
  enum: ['draft', 'sent', 'paid'],
  messages: { enum: 'Must be one of: draft, sent, paid' },
};

type LineItem = { description: string; quantity: number; unit_price_cents: number };
const lineItem = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'quantity', 'unit_price_cents'],
  properties: {
    description: text(1000),
    quantity: { type: 'integer', minimum: 1, maximum: MAX_INT4 },
    unit_price_cents: { type: 'integer', minimum: 0, maximum: MAX_INT4 },
  },
};

type CreateBody = { client_id: string; due_date?: string | null; notes?: string | null; line_items: LineItem[] };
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
};

type UpdateBody = { due_date?: string; notes?: string | null; status?: Status };
const updateBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: { due_date: date, notes, status },
};

// Query values are always strings, and type conversion is off, so numbers are checked by pattern.
type ListQuery = { status?: Status; client_id?: string; limit: string; offset: string };
const listQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status,
    client_id: uuid('Must be a client id'),
    limit: {
      type: 'string',
      pattern: '^0*([1-9]\\d?|100)$',
      default: '50',
      messages: { pattern: 'Must be a whole number from 1 to 100' },
    },
    offset: {
      type: 'string',
      pattern: '^0*\\d{1,15}$', // 15 digits always fit in a safe integer.
      default: '0',
      messages: { pattern: 'Must be a whole number of at most 15 digits' },
    },
  },
};

const summaryProperties = {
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
};
const invoiceSummaryResponse = {
  type: 'object',
  required: Object.keys(summaryProperties),
  properties: summaryProperties,
};

const lineItemProperties = {
  description: { type: 'string' },
  quantity: { type: 'integer' },
  unit_price_cents: { type: 'integer' },
  total_cents: { type: 'integer' },
};
const invoiceResponse = {
  type: 'object',
  required: [...invoiceSummaryResponse.required, 'line_items'],
  properties: {
    ...summaryProperties,
    line_items: {
      type: 'array',
      items: { type: 'object', required: Object.keys(lineItemProperties), properties: lineItemProperties },
    },
  },
};

const invoiceListResponse = {
  type: 'object',
  required: ['invoices', 'total_count', 'limit', 'offset'],
  properties: {
    invoices: { type: 'array', items: invoiceSummaryResponse },
    total_count: { type: 'integer' },
    limit: { type: 'integer' },
    offset: { type: 'integer' },
  },
};

const SELECT_INVOICES = `
  SELECT i.id, i.status, i.due_date, i.notes, i.created_at, i.updated_at,
    json_build_object(
      'id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone, 'postcode', c.postcode
    ) AS client,
    (SELECT sum(l.quantity::bigint * l.unit_price_cents)::bigint
     FROM invoice_line_items l WHERE l.invoice_id = i.id) AS total_cents
  FROM invoices i JOIN clients c ON c.id = i.client_id`;

export const invoiceRoutes = (pool: pg.Pool): FastifyPluginAsync => async (app) => {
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

  const createSchema = { body: createBody, response: { 201: invoiceResponse, ...errorResponses } };
  app.post<{ Body: CreateBody }>('/', { schema: createSchema }, async (req, reply) => {
    const { body } = req;
    // JSON Schema cannot express a limit on a sum.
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
        req.user.id,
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
    return reply.status(201).send(await findInvoice(rows[0].invoice_id, req.user.id));
  });

  const listSchema = { querystring: listQuery, response: { 200: invoiceListResponse, ...errorResponses } };
  app.get<{ Querystring: ListQuery }>('/', { schema: listSchema }, async (req) => {
    const { query } = req;
    const limit = Number(query.limit);
    const offset = Number(query.offset);
    const where = `
      WHERE i.user_id = $1
        AND ($2::text IS NULL OR i.status = $2)
        AND ($3::uuid IS NULL OR i.client_id = $3)`;
    const filters = [req.user.id, query.status, query.client_id];
    const [page, count] = await Promise.all([
      pool.query(`${SELECT_INVOICES} ${where} ORDER BY i.created_at DESC, i.id DESC LIMIT $4 OFFSET $5`, [
        ...filters,
        limit,
        offset,
      ]),
      pool.query(`SELECT count(*) FROM invoices i ${where}`, filters),
    ]);
    return {
      invoices: page.rows,
      total_count: count.rows[0].count,
      limit,
      offset,
    };
  });

  const config = { resource: 'Invoice' };
  const response = { 200: invoiceResponse, ...errorResponses };

  app.get<{ Params: IdParams }>('/:id', { config, schema: { params: idParams, response } }, async (req) =>
    findInvoice(req.params.id, req.user.id),
  );

  const updateSchema = { params: idParams, body: updateBody, response };
  app.patch<{ Params: IdParams; Body: UpdateBody }>('/:id', { config, schema: updateSchema }, async (req) => {
    const { id } = req.params;
    const changes = { ...req.body };
    if (changes.notes !== undefined) changes.notes = blankToNull(changes.notes);
    await updateOwned(pool, 'invoices', id, req.user.id, changes);
    return findInvoice(id, req.user.id);
  });
};
