import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { HttpError } from './errors.ts';
import { errorResponses, id, nullableString, timestamp } from './responses.ts';
import { atLeastOneField, blankToNull, email, idParams, notes, text } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

// Phone and postcode formats vary by country, so these only catch obvious mistakes.
const phone = {
  ...text(40),
  pattern: '^(?=(?:\\D*\\d){5})\\+?[\\d\\s().\\/\\-]+(?:(?:[eE][xX][tT]\\.?|[xX]|#)\\s*\\d+)?$',
  errorMessage: { pattern: 'Must be a valid phone number with at least 5 digits' },
} as const;
const postcode = {
  ...text(12),
  pattern: '^[a-zA-Z\\d][a-zA-Z\\d \\-]*[a-zA-Z\\d]$',
  errorMessage: { pattern: 'Must be a valid postcode' },
} as const;
const paymentTermDays = { type: 'integer', minimum: 0, maximum: 3650 } as const;

const fields = { name: text(200), email, phone, postcode, notes, payment_term_days: paymentTermDays } as const;

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'phone', 'postcode'],
  properties: {
    ...fields,
    payment_term_days: { ...paymentTermDays, default: DEFAULT_PAYMENT_TERM_DAYS },
  },
} as const;

const updateBody = {
  type: 'object',
  additionalProperties: false,
  properties: fields,
  ...atLeastOneField,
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
    id,
    name: { type: 'string' },
    email: { type: 'string' },
    phone: { type: 'string' },
    postcode: { type: 'string' },
    notes: nullableString,
    payment_term_days: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
  },
} as const;

const clientListResponse = {
  type: 'object',
  required: ['clients'],
  properties: { clients: { type: 'array', items: clientResponse } },
} as const;

const params = idParams('Client');

/** Must be registered behind `requireUser`. */
export function clientRoutes(pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs {
  async function findClient(id: string, userId: string) {
    const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!rows[0]) throw new HttpError(404, 'Client not found');
    return rows[0];
  }

  return async (app) => {
    app.post(
      '/',
      { schema: { body: createBody, response: { 201: clientResponse, ...errorResponses } } },
      async (req, reply) => {
        const { body } = req;
        const { rows } = await pool.query(
          `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
          [
            req.user.id,
            body.name,
            body.email,
            body.phone,
            body.postcode,
            blankToNull(body.notes),
            body.payment_term_days,
          ],
        );
        return reply.code(201).send(rows[0]);
      },
    );

    app.get('/', { schema: { response: { 200: clientListResponse, ...errorResponses } } }, async (req) => {
      const { rows } = await pool.query(
        `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
        [req.user.id],
      );
      return { clients: rows };
    });

    app.get('/:id', { schema: { params, response: { 200: clientResponse, ...errorResponses } } }, async (req) =>
      findClient(req.params.id, req.user.id),
    );

    app.patch(
      '/:id',
      { schema: { params, body: updateBody, response: { 200: clientResponse, ...errorResponses } } },
      async (req) => {
        const { id } = req.params;
        const changes = { ...req.body };
        if (changes.notes !== undefined) changes.notes = blankToNull(changes.notes);
        await updateOwned(pool, 'clients', id, req.user.id, changes);
        return findClient(id, req.user.id);
      },
    );
  };
}
