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

export function errorHandler(err: FastifyError | HttpError, _request: FastifyRequest, reply: FastifyReply): void {
  if (err instanceof HttpError) {
    reply.code(err.status).send({ error: { message: err.message, details: err.details } });
    return;
  }
  // Client errors raised by Fastify (body too large, bad URL).
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    reply.code(err.statusCode).send({ error: { message: err.message } });
    return;
  }
  console.error(err);
  reply.code(500).send({ error: { message: 'Internal server error' } });
}
