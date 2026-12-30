import express from 'express';
import type pg from 'pg';
import { authRoutes, requireUser } from './auth.ts';
import { clientRoutes } from './clients.ts';
import { errorHandler, HttpError } from './errors.ts';
import { invoiceRoutes } from './invoices.ts';

export function createApp(pool: pg.Pool): express.Express {
  const app = express();
  app.disable('x-powered-by');

  // Before the body parser, so requests without a valid token never get their body read.
  app.use(['/me', '/clients', '/invoices'], requireUser(pool));
  app.use(express.json({ limit: '1mb' }));

  app.use(authRoutes(pool));
  app.use('/clients', clientRoutes(pool));
  app.use('/invoices', invoiceRoutes(pool));

  app.use(() => {
    throw new HttpError(404, 'Not found');
  });
  app.use(errorHandler);
  return app;
}
