import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { parseJson } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    bodyLimit: 2 ** 20,
    // Node's own default, which Fastify would otherwise turn off.
    requestTimeout: 300_000,
    routerOptions: { ignoreTrailingSlash: true, caseSensitive: false },
    // Errors raised before routing, such as a badly encoded URL.
    frameworkErrors: errorHandler,
  });
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string' }, async (_request: unknown, body: string) =>
    parseJson(body),
  );
  // Any other body is left unread and undefined, which parseBody reports.
  app.addContentTypeParser('*', async () => undefined);

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before body parsing, so requests without a valid token never get their body read.
    signedIn.decorateRequest('user');
    signedIn.addHook('onRequest', requireUser(pool));

    signedIn.get('/me', async (request) => request.user);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });

  return app;
}
