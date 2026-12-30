import { createHash, randomBytes } from 'node:crypto';
import type { FastifyPluginAsyncJsonSchemaToTs } from '@fastify/type-provider-json-schema-to-ts';
import type { onRequestAsyncHookHandler } from 'fastify';
import pg from 'pg';
import { errorResponses, HttpError } from './errors.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { email, isEmail, text } from './validation.ts';

const SESSION_DAYS = 30;
const UNIQUE_VIOLATION = '23505';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireUser`, so only present on routes behind it. */
    user: { id: string; email: string; name: string; created_at: Date };
  }
}

const signUpBody = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password', 'name'],
  properties: {
    email: { ...email, lowercase: true },
    password: {
      type: 'string',
      minLength: 8,
      maxLength: 200,
      messages: { minLength: 'Must be at least 8 characters' },
    },
    name: text(200),
  },
} as const;

const signInBody = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password'],
  properties: {
    email: { type: 'string', trim: true, lowercase: true },
    password: { type: 'string' },
  },
} as const;

const userResponse = {
  type: 'object',
  required: ['id', 'email', 'name', 'created_at'],
  properties: {
    id: { type: 'string' },
    email: { type: 'string' },
    name: { type: 'string' },
    created_at: { type: 'string', format: 'date-time' },
  },
} as const;

const sessionResponse = {
  type: 'object',
  required: ['token', 'expires_at'],
  properties: {
    token: { type: 'string' },
    expires_at: { type: 'string', format: 'date-time' },
  },
} as const;

const hashToken = (token: string) => createHash('sha256').update(token).digest();

// Checked when the email is unknown, so response time does not reveal who has an account.
const dummyHash = hashPassword(randomBytes(16).toString('hex'));

export const authRoutes =
  (pool: pg.Pool): FastifyPluginAsyncJsonSchemaToTs =>
  async (app) => {
    const signUpSchema = { body: signUpBody, response: { 201: userResponse, ...errorResponses } } as const;
    app.post('/users', { schema: signUpSchema }, async (request, reply) => {
      const { body } = request;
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

    const signInSchema = { body: signInBody, response: { 201: sessionResponse, ...errorResponses } } as const;
    app.post('/sessions', { schema: signInSchema }, async (request, reply) => {
      const { body } = request;
      // An address that could not have signed up matches nobody, and may not be storable text.
      const { rows } = isEmail(body.email)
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

/** Must be registered behind `requireUser`. */
export const meRoutes: FastifyPluginAsyncJsonSchemaToTs = async (app) => {
  // The cast is because the schema describes the JSON, where dates are strings.
  app.get('/me', { schema: { response: { 200: userResponse, ...errorResponses } } }, async (request) => {
    return request.user as any;
  });
};

/** Requires a valid bearer token and puts its user in `request.user`. */
export function requireUser(pool: pg.Pool): onRequestAsyncHookHandler {
  return async (request, reply) => {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const { rows } = token
      ? await pool.query(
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
