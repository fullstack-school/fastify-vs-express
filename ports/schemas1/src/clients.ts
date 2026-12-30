import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';
import { updateOwned } from './db.ts';
import { errorResponses, HttpError } from './errors.ts';
import { blankToNull, email, formattedText, idParams, notes, text, type IdParams } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

// Phone and postcode formats vary by country, so these only catch obvious mistakes.
const phone = formattedText(
  40,
  '^(?=(\\D*\\d){5})\\+?[\\d\\s()./\\-]+(?i:(ext\\.?|x|#)\\s*\\d+)?$',
  'Must be a valid phone number with at least 5 digits',
);
const postcode = formattedText(12, '^[a-zA-Z\\d][a-zA-Z\\d \\-]*[a-zA-Z\\d]$', 'Must be a valid postcode');

type ClientFields = {
  name: string;
  email: string;
  phone: string;
  postcode: string;
  notes?: string | null;
  payment_term_days: number;
};
const paymentTermDays = { type: 'integer', minimum: 0, maximum: 3650 };
const fields = { name: text(200), email, phone, postcode, notes, payment_term_days: paymentTermDays };

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'phone', 'postcode'],
  properties: { ...fields, payment_term_days: { ...paymentTermDays, default: DEFAULT_PAYMENT_TERM_DAYS } },
};
const updateBody = { type: 'object', additionalProperties: false, minProperties: 1, properties: fields };

const clientResponse = {
  type: 'object',
  required: COLUMNS.split(', '),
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
};
const clientListResponse = {
  type: 'object',
  required: ['clients'],
  properties: { clients: { type: 'array', items: clientResponse } },
};

export const clientRoutes = (pool: pg.Pool): FastifyPluginAsync => async (app) => {
  async function findClient(id: string, userId: string) {
    const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!rows[0]) throw new HttpError(404, 'Client not found');
    return rows[0];
  }

  const createSchema = { body: createBody, response: { 201: clientResponse, ...errorResponses } };
  app.post<{ Body: ClientFields }>('/', { schema: createSchema }, async (req, reply) => {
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
    return reply.status(201).send(rows[0]);
  });

  app.get('/', { schema: { response: { 200: clientListResponse, ...errorResponses } } }, async (req) => {
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
      [req.user.id],
    );
    return { clients: rows };
  });

  const config = { resource: 'Client' };
  const response = { 200: clientResponse, ...errorResponses };

  app.get<{ Params: IdParams }>('/:id', { config, schema: { params: idParams, response } }, async (req) =>
    findClient(req.params.id, req.user.id),
  );

  const updateSchema = { params: idParams, body: updateBody, response };
  app.patch<{ Params: IdParams; Body: Partial<ClientFields> }>(
    '/:id',
    { config, schema: updateSchema },
    async (req) => {
      const { id } = req.params;
      const changes = { ...req.body };
      if (changes.notes !== undefined) changes.notes = blankToNull(changes.notes);
      await updateOwned(pool, 'clients', id, req.user.id, changes);
      return findClient(id, req.user.id);
    },
  );
};
