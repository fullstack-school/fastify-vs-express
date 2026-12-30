import fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { schemaErrorFormatter, validatorCompiler } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = fastify({
    bodyLimit: 1024 * 1024,
    requestTimeout: 300_000, // Node's default, which Fastify otherwise turns off.
    // Long ids get the same 404 as other malformed ones, up to Node's own limit on URLs.
    routerOptions: { ignoreTrailingSlash: true, caseSensitive: false, maxParamLength: 16_384 },
    frameworkErrors: errorHandler,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSchemaErrorFormatter(schemaErrorFormatter());
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });

  // Anything but JSON is left unread, and validation then reports the missing body.
  app.removeContentTypeParser('text/plain');
  app.addContentTypeParser('*', (_req, _payload, done) => done(null));

  app.decorateRequest('user');
  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest comes before body parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });

  return app;
}
