import type { ErrorRequestHandler } from 'express';

export type FieldError = { field: string; message: string };

export class HttpError extends Error {
  status: number;
  details: FieldError[] | undefined;

  constructor(status: number, message: string, details?: FieldError[]) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { message: err.message, details: err.details } });
    return;
  }
  // Client errors raised by Express and its body parser (bad JSON, body too large, bad URL).
  if (err?.status >= 400 && err.status < 500) {
    const message = err.type === 'entity.parse.failed' ? 'Request body is not valid JSON' : err.message;
    res.status(err.status).json({ error: { message } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { message: 'Internal server error' } });
};
