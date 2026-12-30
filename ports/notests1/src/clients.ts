import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { errorResponses, HttpError } from './errors.ts';
import { blankToNull, email, idParams, noChangesMessage, notes, text } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

// Phone and postcode formats vary by country, so these only catch obvious mistakes.
const phone = {
  ...text(40),
  pattern: '^\\+?[\\d\\s().\\/\\-]+(?:(?:[eE][xX][tT]\\.?|[xX]|#)\\s*\\d+)?$',
  allOf: [{ pattern: '^(?:\\D*\\d){5}', messages: { pattern: 'Must have at least 5 digits' } }],
  messages: { minLength: 'Must not be empty', pattern: 'Must be a valid phone number' },
} as const;
const postcode = {
  ...text(12),
  pattern: '^[a-zA-Z\\d][a-zA-Z\\d \\-]*[a-zA-Z\\d]$',
  messages: { minLength: 'Must not be empty', pattern: 'Must be a valid postcode' },
} as const;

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
  minProperties: 1,
  properties: fields,
  messages: noChangesMessage,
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

export const clientRoutes = (pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs => async (app) => {
  async function findClient(id: string, userId: string) {
    const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!rows[0]) throw new HttpError(404, 'Client not found');
    return rows[0];
  }

  app.post(
    '/',
    { schema: { body: createBody, response: { 201: clientResponse, ...errorResponses } } },
    async (req, reply) => {
      const { name, email, phone, postcode, notes, payment_term_days } = req.body;
      const { rows } = await pool.query(
        `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [req.user.id, name, email, phone, postcode, blankToNull(notes), payment_term_days],
      );
      return reply.code(201).send(rows[0]);
    },
  );

  app.get('/', { schema: { response: { 200: clientListResponse, ...errorResponses } } }, async (req, reply) => {
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
      [req.user.id],
    );
    return reply.send({ clients: rows });
  });

  app.get(
    '/:id',
    { schema: { params, response: { 200: clientResponse, ...errorResponses } } },
    async (req, reply) => reply.send(await findClient(req.params.id, req.user.id)),
  );

  app.patch(
    '/:id',
    { schema: { params, body: updateBody, response: { 200: clientResponse, ...errorResponses } } },
    async (req, reply) => {
      const { id } = req.params;
      const changes = { ...req.body };
      if (changes.notes !== undefined) changes.notes = blankToNull(changes.notes);
      await updateOwned(pool, 'clients', id, req.user.id, changes);
      return reply.send(await findClient(id, req.user.id));
    },
  );
};
