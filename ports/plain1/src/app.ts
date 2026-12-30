import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, meRoutes, requireUser } from './auth.ts';
import { parseJson } from './body.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, notFoundHandler } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    bodyLimit: 1024 * 1024,
    // Node's own default. Fastify would otherwise turn it off, letting slow requests hold connections open.
    requestTimeout: 300_000,
    routerOptions: {
      caseSensitive: false,
      ignoreTrailingSlash: true,
      // Longer than Node lets a URL be, so an overlong id is a 404 like any other malformed one.
      maxParamLength: 16 * 1024,
    },
    // Bad URLs are rejected before routing, so they do not reach the error handler by themselves.
    frameworkErrors: errorHandler,
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parseJson);
  // Leaves any other body unread and undefined, which parseBody reports.
  app.addContentTypeParser('*', async () => undefined);

  app.decorateRequest('user');

  app.register(authRoutes(pool));
  for (const [prefix, routes] of [
    ['/me', meRoutes()],
    ['/clients', clientRoutes(pool)],
    ['/invoices', invoiceRoutes(pool)],
  ] as const) {
    app.register(
      async (scope) => {
        // onRequest runs before body parsing, so requests without a valid token never get their body read.
        scope.addHook('onRequest', requireUser(pool));
        // Set again here so that unknown paths under the prefix need a token too.
        scope.setNotFoundHandler(notFoundHandler);
        scope.register(routes);
      },
      { prefix },
    );
  }
  return app;
}
