import { fastify, type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, requireUser } from './auth.ts';
import { BODY_LIMIT, parseJsonBodies } from './body.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = fastify({
    bodyLimit: BODY_LIMIT,
    // Node's own default. Fastify turns it off, which lets slow requests hold connections open forever.
    requestTimeout: 300_000,
    routerOptions: {
      caseSensitive: false,
      ignoreTrailingSlash: true,
      // Node's limit on header size already bounds the URL. Over-long ids are a 404 like any other bad id.
      maxParamLength: 16_384,
    },
    // Errors raised before routing, such as a malformed URL.
    frameworkErrors: errorHandler,
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(async () => {
    throw new HttpError(404, 'Not found');
  });
  parseJsonBodies(app);
  app.decorateRequest('user');

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before body parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.get('/me', async (req) => req.user);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });
  return app;
}
