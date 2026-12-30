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

const errorResponse = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string' },
        details: {
          type: 'array',
          items: {
            type: 'object',
            required: ['field', 'message'],
            properties: { field: { type: 'string' }, message: { type: 'string' } },
          },
        },
      },
    },
  },
} as const;

/** Response schemas for errors, to spread into a route's `response`. */
export const errorResponses = { '4xx': errorResponse, '5xx': errorResponse } as const;

export function errorHandler(err: FastifyError | HttpError, _req: FastifyRequest, reply: FastifyReply): void {
  if (err instanceof HttpError) {
    reply.code(err.statusCode).send({ error: { message: err.message, details: err.details } });
    return;
  }
  // Client errors raised by Fastify itself (bad JSON, body too large, bad URL).
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    const message = err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ? 'Request body is not valid JSON' : err.message;
    reply.code(err.statusCode).send({ error: { message } });
    return;
  }
  console.error(err);
  reply.code(500).send({ error: { message: 'Internal server error' } });
}
