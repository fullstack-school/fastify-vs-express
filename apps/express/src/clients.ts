import { Router } from 'express';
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

export function clientRoutes(pool: pg.Pool): Router {
  const router = Router();

  async function findClient(id: string, userId: string) {
    const { rows } = await pool.query(`SELECT ${COLUMNS} FROM clients WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!rows[0]) throw new HttpError(404, 'Client not found');
    return rows[0];
  }

  router.post('/', async (req, res) => {
    const body = parseBody(createBody, req.body);
    const { rows } = await pool.query(
      `INSERT INTO clients (user_id, name, email, phone, postcode, notes, payment_term_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
      [res.locals.user.id, body.name, body.email, body.phone, body.postcode, body.notes, body.payment_term_days],
    );
    res.status(201).json(rows[0]);
  });

  router.get('/', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM clients WHERE user_id = $1 ORDER BY lower(name), id`,
      [res.locals.user.id],
    );
    res.json({ clients: rows });
  });

  router.get('/:id', async (req, res) => {
    res.json(await findClient(parseId(req.params.id, 'Client'), res.locals.user.id));
  });

  router.patch('/:id', async (req, res) => {
    const id = parseId(req.params.id, 'Client');
    const changes = parseChanges(updateBody, req.body);
    await updateOwned(pool, 'clients', id, res.locals.user.id, changes);
    res.json(await findClient(id, res.locals.user.id));
  });

  return router;
}
