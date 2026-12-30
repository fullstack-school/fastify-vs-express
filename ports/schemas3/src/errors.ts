import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { fieldErrors } from './validation.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** What the route's `:id` refers to, for the 404 message when the id is malformed. */
    resource?: string;
  }
}

export type FieldError = { field: string; message: string };

export class HttpError extends Error {
  statusCode: number;
  details: FieldError[] | undefined;

  constructor(statusCode: number, message: string, details?: FieldError[]) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

/** Turns a schema validation failure into the response the API documents. */
function validationError(err: FastifyError, request: FastifyRequest): HttpError {
  const errors = err.validation ?? [];
  if (err.validationContext === 'params') {
    return new HttpError(404, `${request.routeOptions.config.resource ?? 'Resource'} not found`);
  }
  if (err.validationContext === 'body') {
    if (request.body === undefined) {
      return new HttpError(400, 'Request body must be JSON, sent with Content-Type: application/json');
    }
    if (errors.some((error) => error.keyword === 'minProperties')) {
      return new HttpError(400, 'Provide at least one field to change');
    }
  }
  return new HttpError(400, 'Validation failed', fieldErrors(errors));
}

export function errorHandler(cause: FastifyError | HttpError, request: FastifyRequest, reply: FastifyReply): void {
  const err = 'validation' in cause && cause.validation ? validationError(cause, request) : cause;

  // Our own errors, and client errors raised by Fastify (bad JSON, body too large, bad URL).
  if (err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500) {
    const message =
      'code' in err && err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ? 'Request body is not valid JSON' : err.message;
    const details = err instanceof HttpError ? err.details : undefined;
    reply.code(err.statusCode).send({ error: { message, details } });
    return;
  }
  console.error(err);
  reply.code(500).send({ error: { message: 'Internal server error' } });
}
