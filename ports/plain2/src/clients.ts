import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { updateOwned } from './db.ts';
import { HttpError } from './errors.ts';
import { email, notes, parseBody, parseChanges, parseId, text } from './validation.ts';

const DEFAULT_PAYMENT_TERM_DAYS = 30;

const COLUMNS = 'id, name, email, phone, postcode, notes, payment_term_days, created_at, updated_at';

// Phone and postcode formats vary by country, so these only catch obvious mistakes.
const phone = text(40)
  .regex(/^\+?[\d\s().\/-]+((ext\.?|x|#)\s*\d+)?$/i, 'Must be a valid phone number')
  .refine((value) => value.replace(/\D/g, '').length >= 5, 'Must have at least 5 digits');
const postcode = text(12).regex(/^[a-z\d][a-z\d -]*[a-z\d]$/i, 'Must be a valid postcode');

const fields = {
  name: text(200),
  email,
  phone,
  postcode,
  notes: notes.optional(),
  payment_term_days: z.int().min(0).max(3650),
};

const createBody = z.strictObject({
  ...fields,
  payment_term_days: fields.payment_term_days.default(DEFAULT_PAYMENT_TERM_DAYS),
});
const updateBody = z.strictObject(fields).partial();

export function clientRoutes(pool: pg.Pool): FastifyPluginAsync {
  return async (app) => {
    async function findClient(id: string, userId: string) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
      if (!rows[0]) throw new HttpError(404, 'Client not found');
      return rows[0];
    }

    app.post('/', async (request, reply) => {
      const body = parseBody(createBody, request.body);
      const { rows } = await pool.query(
        `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [request.user.id, body.name, body.email, body.phone, body.postcode, body.notes, body.payment_term_days],
      );
      reply.code(201);
      return rows[0];
    });

    app.get('/', async (request) => {
      const { rows } = await pool.query(
        `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
        [request.user.id],
      );
      return { clients: rows };
    });

    app.get<{ Params: { id: string } }>('/:id', async (request) => {
      return await findClient(parseId(request.params.id, 'Client'), request.user.id);
    });

    app.patch<{ Params: { id: string } }>('/:id', async (request) => {
      const id = parseId(request.params.id, 'Client');
      const changes = parseChanges(updateBody, request.body);
      await updateOwned(pool, 'clients', id, request.user.id, changes);
      return await findClient(id, request.user.id);
    });
  };
}
