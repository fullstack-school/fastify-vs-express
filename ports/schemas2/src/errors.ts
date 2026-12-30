import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { validationFailure } from './validation.ts';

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

const errorBody = {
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

/** Response schemas for errors, to spread into every route's `response`. */
export const errorResponses = { '4xx': errorBody, '5xx': errorBody } as const;

const FASTIFY_MESSAGES: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'Request body is not valid JSON',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'Request body is empty',
};

export function errorHandler(thrown: FastifyError | HttpError, request: FastifyRequest, reply: FastifyReply) {
  const err = 'validation' in thrown && thrown.validation ? validationFailure(thrown, request) : thrown;

  if (err instanceof HttpError) {
    return reply.code(err.statusCode).send({ error: { message: err.message, details: err.details } });
  }
  // Client errors raised by Fastify itself (bad JSON, body too large, bad URL).
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return reply.code(err.statusCode).send({ error: { message: FASTIFY_MESSAGES[err.code] ?? err.message } });
  }
  console.error(err);
  return reply.code(500).send({ error: { message: 'Internal server error' } });
}
