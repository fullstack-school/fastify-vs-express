import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, meRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { ajvOptions } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    ajv: ajvOptions,
    bodyLimit: 1024 * 1024,
    // Fastify turns off Node's limit on how long a client may take to send a request.
    requestTimeout: 300_000,
    routerOptions: {
      caseSensitive: false,
      ignoreTrailingSlash: true,
      // As long as any URL Node accepts, so an overlong id is an ordinary 404.
      maxParamLength: 16_384,
    },
    // Errors raised before routing, such as a malformed URL, skip setErrorHandler.
    frameworkErrors: errorHandler,
  });

  // Only JSON is accepted; Fastify would also parse text/plain.
  app.removeContentTypeParser('text/plain');
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before body parsing, so requests without a valid token never get their body read.
    signedIn.decorateRequest('user');
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(meRoutes);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });
  return app;
}
