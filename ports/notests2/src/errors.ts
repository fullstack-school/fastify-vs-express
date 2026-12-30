import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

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

export const NOT_JSON = 'Request body must be JSON, sent with Content-Type: application/json';

/** Body errors raised by Fastify that get our own wording. All are reported as 400. */
const BODY_ERRORS: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'Request body is not valid JSON',
  FST_ERR_CTP_EMPTY_JSON_BODY: NOT_JSON,
  FST_ERR_CTP_INVALID_MEDIA_TYPE: NOT_JSON,
};

export function errorHandler(err: FastifyError | HttpError, _req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof HttpError) {
    return reply.code(err.statusCode).send({ error: { message: err.message, details: err.details } });
  }
  const bodyError = BODY_ERRORS[err.code];
  if (bodyError) return reply.code(400).send({ error: { message: bodyError } });
  // Other client errors raised by Fastify (body too large, bad URL).
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return reply.code(err.statusCode).send({ error: { message: err.message } });
  }
  console.error(err);
  return reply.code(500).send({ error: { message: 'Internal server error' } });
}
