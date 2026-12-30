import { createHash, randomBytes } from 'node:crypto';
import type { FastifyPluginAsync, onRequestAsyncHookHandler } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { HttpError } from './errors.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { email, parseBody, text } from './validation.ts';

type User = { id: string; email: string; name: string; created_at: Date };

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireUser, so only there on routes that need a token. */
    user: User;
  }
}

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

export function authRoutes(pool: pg.Pool): FastifyPluginAsync {
  return async (app) => {
    app.post('/users', async (request, reply) => {
      const body = parseBody(signUpBody, request.body);
      try {
        const { rows } = await pool.query(
          `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
           RETURNING id, email, name, created_at`,
          [body.email, body.name, await hashPassword(body.password)],
        );
        reply.code(201);
        return rows[0];
      } catch (err) {
        if (err instanceof pg.DatabaseError && err.code === UNIQUE_VIOLATION) {
          throw new HttpError(409, 'An account with this email already exists');
        }
        throw err;
      }
    });

    app.post('/sessions', async (request, reply) => {
      const body = parseBody(signInBody, request.body);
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
      reply.code(201);
      return { token, expires_at: session.rows[0].expires_at };
    });
  };
}

export function meRoutes(): FastifyPluginAsync {
  return async (app) => {
    app.get('/', async (request) => request.user);
  };
}

/** Requires a valid bearer token and puts its user in `request.user`. */
export function requireUser(pool: pg.Pool): onRequestAsyncHookHandler {
  return async (request, reply) => {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const { rows } = token
      ? await pool.query<User>(
          `SELECT u.id, u.email, u.name, u.created_at
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = $1 AND s.expires_at > now()`,
          [hashToken(token)],
        )
      : { rows: [] };
    if (!rows[0]) {
      reply.header('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, 'A valid bearer token is required');
    }
    request.user = rows[0];
  };
}
