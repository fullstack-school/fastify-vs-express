import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, meRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { ajv } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    ajv,
    bodyLimit: 1024 * 1024,
    // Fastify answers 414 to path parameters over 100 characters; let them reach the id check and get a 404.
    // Node limits the whole request head to 16 KB anyway.
    routerOptions: { caseSensitive: false, ignoreTrailingSlash: true, maxParamLength: 16 * 1024 },
    // Errors raised before routing, such as a malformed URL, bypass setErrorHandler.
    frameworkErrors: errorHandler,
  });
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });

  // Leave the body undefined unless it is JSON; the error handler explains what is expected.
  app.removeContentTypeParser('text/plain');
  app.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    signedIn.decorateRequest('user');
    // onRequest comes before body parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(meRoutes);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });
  return app;
}
