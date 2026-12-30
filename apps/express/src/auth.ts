import { createHash, randomBytes } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import pg from 'pg';
import { z } from 'zod';
import { HttpError } from './errors.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { email, parseBody, text } from './validation.ts';

const SESSION_DAYS = 30;
const UNIQUE_VIOLATION = '23505';

const signUpBody = z.strictObject({
  email: email.transform((value) => value.toLowerCase()),
  password: z.string().min(8, 'Must be at least 8 characters').max(200),
  name: text(200),
});

const signInBody = z.strictObject({
  email: z.string().trim().toLowerCase(),
  password: z.string(),
});

const hashToken = (token: string) => createHash('sha256').update(token).digest();

// Checked when the email is unknown, so response time does not reveal who has an account.
const dummyHash = hashPassword(randomBytes(16).toString('hex'));

export function authRoutes(pool: pg.Pool): Router {
  const router = Router();

  router.post('/users', async (req, res) => {
    const body = parseBody(signUpBody, req.body);
    try {
      const { rows } = await pool.query(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
         RETURNING id, email, name, created_at`,
        [body.email, body.name, await hashPassword(body.password)],
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err instanceof pg.DatabaseError && err.code === UNIQUE_VIOLATION) {
        throw new HttpError(409, 'An account with this email already exists');
      }
      throw err;
    }
  });

  router.post('/sessions', async (req, res) => {
    const body = parseBody(signInBody, req.body);
    // An address that could not have signed up matches nobody, and may not be storable text.
    const known = email.safeParse(body.email).success;
    const { rows } = known
      ? await pool.query('SELECT id, password_hash FROM users WHERE lower(email) = $1', [body.email])
      : { rows: [] };
    const user = rows[0];
    const passwordMatches = await verifyPassword(body.password, user?.password_hash ?? (await dummyHash));
    if (!user || !passwordMatches) throw new HttpError(401, 'Wrong email or password');

    await pool.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [user.id]);
    const token = randomBytes(32).toString('base64url');
    const session = await pool.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3)) RETURNING expires_at`,
      [hashToken(token), user.id, SESSION_DAYS],
    );
    res.status(201).json({ token, expires_at: session.rows[0].expires_at });
  });

  router.get('/me', (_req, res) => {
    res.json(res.locals.user);
  });

  return router;
}

/** Requires a valid bearer token and puts its user in `res.locals.user`. */
export function requireUser(pool: pg.Pool): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer +(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const { rows } = token
      ? await pool.query(
          `SELECT u.id, u.email, u.name, u.created_at
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = $1 AND s.expires_at > now()`,
          [hashToken(token)],
        )
      : { rows: [] };
    if (!rows[0]) {
      res.set('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, 'A valid bearer token is required');
    }
    res.locals.user = rows[0];
    next();
  };
}
