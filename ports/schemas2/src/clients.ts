import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { errorResponses, HttpError } from './errors.ts';
import { atLeastOneField, email, idParams, notes, patternedText, text } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

// Phone and postcode formats vary by country, so these only catch obvious mistakes.
const phone = patternedText(
  40,
  '^(?=(\\D*\\d){5})\\+?[\\d\\s().\\/\\-]+(([eE][xX][tT]\\.?|[xX]|#)\\s*\\d+)?$',
  'Must be a valid phone number with at least 5 digits',
);
const postcode = patternedText(12, '^[a-zA-Z\\d][a-zA-Z\\d \\-]*[a-zA-Z\\d]$', 'Must be a valid postcode');

const fields = {
  name: text(200),
  email,
  phone,
  postcode,
  notes,
  payment_term_days: { type: 'integer', minimum: 0, maximum: 3650 },
} as const;

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'phone', 'postcode'],
  properties: {
    ...fields,
    payment_term_days: { ...fields.payment_term_days, default: DEFAULT_PAYMENT_TERM_DAYS },
  },
} as const;

const updateBody = {
  type: 'object',
  additionalProperties: false,
  ...atLeastOneField,
  properties: fields,
} as const;

const clientResponse = {
  type: 'object',
  required: [
    'id',
    'name',
    'email',
    'phone',
    'postcode',
    'notes',
    'payment_term_days',
    'created_at',
    'updated_at',
  ],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    phone: { type: 'string' },
    postcode: { type: 'string' },
    notes: { type: 'string', nullable: true },
    payment_term_days: { type: 'integer' },
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
} as const;

const clientListResponse = {
  type: 'object',
  required: ['clients'],
  properties: { clients: { type: 'array', items: clientResponse } },
} as const;

const params = idParams('Client');

export const clientRoutes =
  (pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs =>
  async (app) => {
    async function findClient(id: string, userId: string) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
      if (!rows[0]) throw new HttpError(404, 'Client not found');
      return rows[0];
    }

    const createSchema = { body: createBody, response: { 201: clientResponse, ...errorResponses } } as const;
    app.post('/', { schema: createSchema }, async (request, reply) => {
      const { body } = request;
      const { rows } = await pool.query(
        `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [request.user.id, body.name, body.email, body.phone, body.postcode, body.notes, body.payment_term_days],
      );
      reply.code(201);
      return rows[0];
    });

    const listSchema = { response: { 200: clientListResponse, ...errorResponses } } as const;
    app.get('/', { schema: listSchema }, async (request) => {
      const { rows } = await pool.query(
        `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
        [request.user.id],
      );
      return { clients: rows };
    });

    const readSchema = { params, response: { 200: clientResponse, ...errorResponses } } as const;
    app.get('/:id', { schema: readSchema }, async (request) => findClient(request.params.id, request.user.id));

    app.patch('/:id', { schema: { ...readSchema, body: updateBody } }, async (request) => {
      const { id } = request.params;
      await updateOwned(pool, 'clients', id, request.user.id, request.body);
      return findClient(id, request.user.id);
    });
  };
