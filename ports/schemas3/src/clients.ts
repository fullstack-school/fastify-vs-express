import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { HttpError } from './errors.ts';
import { email, errorResponse, idParams, notes, text } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

const paymentTermDays = { type: 'integer', minimum: 0, maximum: 3650 } as const;

const fields = {
  name: text(200),
  email,
  phone: { ...text(40), allOf: [{ format: 'phone' }, { format: 'five-digits' }] },
  postcode: { ...text(12), format: 'postcode' },
  notes,
  payment_term_days: paymentTermDays,
} as const;

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'phone', 'postcode'],
  properties: { ...fields, payment_term_days: { ...paymentTermDays, default: DEFAULT_PAYMENT_TERM_DAYS } },
} as const;

const updateBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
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

export const clientRoutes =
  (pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs =>
  async (app) => {
    const config = { resource: 'Client' };

    async function findClient(id: string, userId: string) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
      if (!rows[0]) throw new HttpError(404, 'Client not found');
      return rows[0];
    }

    const createSchema = { body: createBody, response: { 201: clientResponse, default: errorResponse } } as const;
    app.post('/', { schema: createSchema }, async (request, reply) => {
      const body = request.body;
      const { rows } = await pool.query(
        `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [
          request.user.id,
          body.name,
          body.email,
          body.phone,
          body.postcode,
          body.notes || null,
          body.payment_term_days,
        ],
      );
      return reply.code(201).send(rows[0]);
    });

    const listSchema = { response: { 200: clientListResponse, default: errorResponse } } as const;
    app.get('/', { schema: listSchema }, async (request) => {
      const { rows } = await pool.query(
        `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
        [request.user.id],
      );
      return { clients: rows };
    });

    const getSchema = { params: idParams, response: { 200: clientResponse, default: errorResponse } } as const;
    app.get('/:id', { config, schema: getSchema }, async (request) => findClient(request.params.id, request.user.id));

    app.patch('/:id', { config, schema: { ...getSchema, body: updateBody } }, async (request) => {
      const { id } = request.params;
      const changes = { ...request.body };
      if (changes.notes === '') changes.notes = null;
      await updateOwned(pool, 'clients', id, request.user.id, changes);
      return findClient(id, request.user.id);
    });
  };
