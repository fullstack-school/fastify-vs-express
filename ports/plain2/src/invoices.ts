import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { updateOwned } from './db.ts';
import { HttpError } from './errors.ts';
import { date, notes, parse, parseBody, parseChanges, parseId, text } from './validation.ts';

const MAX_INT4 = 2 ** 31 - 1;

const status = z.enum(['draft', 'sent', 'paid']);

const lineItem = z.strictObject({
  description: text(1000),
  quantity: z.int().min(1).max(MAX_INT4),
  unit_price_cents: z.int().min(0).max(MAX_INT4),
});

const createBody = z.strictObject({
  client_id: z.guid('Must be a client id'),
  due_date: date.nullish(),
  notes: notes.optional(),
  line_items: z
    .array(lineItem)
    .min(1, 'Must have at least one line item')
    .max(500)
    .refine(
      (items) => items.reduce((sum, item) => sum + item.quantity * item.unit_price_cents, 0) <= Number.MAX_SAFE_INTEGER,
      'Invoice total is too large',
    ),
});

const updateBody = z.strictObject({ due_date: date, notes, status }).partial();

const wholeNumber = z.string().regex(/^\d+$/, 'Must be a whole number').transform(Number);

const listQuery = z.strictObject({
  status: status.optional(),
  client_id: z.guid('Must be a client id').optional(),
  limit: wholeNumber.pipe(z.int().min(1).max(100)).default(50),
  offset: wholeNumber.pipe(z.int()).default(0),
});

const SELECT_INVOICES = `
  SELECT i.id, i.status, i.due_date, i.notes, i.created_at, i.updated_at,
    json_build_object(
      'id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone, 'postcode', c.postcode
    ) AS client,
    (SELECT sum(l.quantity::bigint * l.unit_price_cents)::bigint
     FROM invoice_line_items l WHERE l.invoice_id = i.id) AS total_cents
  FROM invoices i JOIN clients c ON c.id = i.client_id`;

export function invoiceRoutes(pool: pg.Pool): FastifyPluginAsync {
  return async (app) => {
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

    app.post('/', async (request, reply) => {
      const body = parseBody(createBody, request.body);
      const userId = request.user.id;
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
      return await findInvoice(rows[0].invoice_id, userId);
    });

    app.get('/', async (request) => {
      const query = parse(listQuery, request.query);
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

    app.get<{ Params: { id: string } }>('/:id', async (request) => {
      return await findInvoice(parseId(request.params.id, 'Invoice'), request.user.id);
    });

    app.patch<{ Params: { id: string } }>('/:id', async (request) => {
      const id = parseId(request.params.id, 'Invoice');
      const changes = parseChanges(updateBody, request.body);
      await updateOwned(pool, 'invoices', id, request.user.id, changes);
      return await findInvoice(id, request.user.id);
    });
  };
}
