import { finished } from 'node:stream';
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

export function errorHandler(err: FastifyError | HttpError, req: FastifyRequest, reply: FastifyReply): void {
  if (err instanceof HttpError) {
    reply.code(err.status).send({ error: { message: err.message, details: err.details } });
    return;
  }
  // Client errors raised by Fastify (body too large, bad URL).
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    reply.code(err.statusCode);
    const send = () => void reply.send({ error: { message: err.message } });
    // Answering while the client is still sending can reset the connection before it reads the answer,
    // so the rest of an oversized body is read and thrown away first.
    if (err.statusCode === 413) finished(req.raw.unpipe().resume(), send);
    else send();
    return;
  }
  console.error(err);
  reply.code(500).send({ error: { message: 'Internal server error' } });
}
