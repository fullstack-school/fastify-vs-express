import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, meRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { ajvOptions } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    bodyLimit: 1024 * 1024,
    // Node's own default. Fastify turns it off, which would let slow requests hold connections open.
    requestTimeout: 300_000,
    routerOptions: {
      ignoreTrailingSlash: true,
      caseSensitive: false,
      // Node caps the whole URL at about this much. A lower limit would answer long ids with a 414, not a 404.
      maxParamLength: 16 * 1024,
    },
    ajv: { customOptions: ajvOptions },
    // Errors from before routing, such as a malformed URL, do not reach setErrorHandler.
    frameworkErrors: errorHandler,
  });
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });

  // Only JSON is accepted. Any other body is left undefined, which the error handler explains.
  app.removeContentTypeParser('text/plain');
  app.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));

  app.decorateRequest('user');
  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before body parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(meRoutes);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });
  return app;
}
