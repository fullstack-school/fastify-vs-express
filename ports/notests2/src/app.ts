import type { JsonSchemaToTsProvider } from '@fastify/type-provider-json-schema-to-ts';
import fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes, profileRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError, NOT_JSON } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';
import { ajvOptions, validationError } from './validation.ts';

export function createApp(pool: pg.Pool): FastifyInstance {
  const app = fastify({
    bodyLimit: 1024 * 1024,
    routerOptions: {
      caseSensitive: false,
      ignoreTrailingSlash: true,
      // Long ids should reach validation and get the usual 404, not a 414.
      maxParamLength: 16 * 1024,
    },
    ajv: { customOptions: ajvOptions },
    schemaErrorFormatter: validationError,
    // Errors from before routing, such as a badly encoded URL.
    frameworkErrors: errorHandler,
  }).withTypeProvider<JsonSchemaToTsProvider>();

  // Fastify also parses text/plain by default. This API only takes JSON.
  app.removeContentTypeParser('text/plain');
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(() => {
    throw new HttpError(404, 'Not found');
  });
  // Bodies are required wherever there is a body schema; without this, a missing one
  // would be reported as a validation error.
  app.addHook('preValidation', async (req) => {
    if (req.routeOptions.schema?.body && req.body === undefined) {
      throw new HttpError(400, NOT_JSON);
    }
  });

  app.register(authRoutes(pool));
  app.register(async (signedIn) => {
    // onRequest runs before body parsing, so requests without a valid token never get their body read.
    signedIn.addHook('onRequest', requireUser(pool));
    signedIn.register(profileRoutes);
    signedIn.register(clientRoutes(pool), { prefix: '/clients' });
    signedIn.register(invoiceRoutes(pool), { prefix: '/invoices' });
  });
  return app;
}
