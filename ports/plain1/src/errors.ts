import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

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

export function errorHandler(err: FastifyError | HttpError, _request: FastifyRequest, reply: FastifyReply) {
  if (err instanceof HttpError) {
    return reply.code(err.status).send({ error: { message: err.message, details: err.details } });
  }
  // Client errors raised by Fastify (body too large, bad URL).
  if (err?.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return reply.code(err.statusCode).send({ error: { message: err.message } });
  }
  console.error(err);
  return reply.code(500).send({ error: { message: 'Internal server error' } });
}

export async function notFoundHandler() {
  throw new HttpError(404, 'Not found');
}
