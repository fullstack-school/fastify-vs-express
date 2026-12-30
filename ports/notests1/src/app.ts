import fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { ajvOptions, schemaErrorFormatter } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = fastify({
    ajv: ajvOptions,
    schemaErrorFormatter,
    // Malformed URLs never reach a route, so they skip the normal error handler.
    frameworkErrors: errorHandler,
    // Node's default. Fastify turns it off, which lets slow clients hold connections open.
    requestTimeout: 300_000,
    routerOptions: {
      ignoreTrailingSlash: true,
      caseSensitive: false,
      // Longer than any URL Node accepts, so an overlong id is a 404 like any other malformed id.
      maxParamLength: 16_384,
    },
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });
  // Only JSON bodies are accepted.
  app.removeContentTypeParser('text/plain');
  app.decorateRequest('user');

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });

  return app;
}
