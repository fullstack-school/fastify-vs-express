import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { fieldErrors } from './validation.ts';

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

const errorSchema = {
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
};

/** Response schemas for errors, to spread into each route's `response`. */
export const errorResponses = { '4xx': errorSchema, '5xx': errorSchema };

const NOT_JSON = 'Request body must be JSON, sent with Content-Type: application/json';

/** Turns errors raised by Fastify itself into the ones this API documents. */
function toHttpError(err: FastifyError | HttpError, req: FastifyRequest): HttpError | undefined {
  if (err instanceof HttpError) return err;

  if (err.validation) {
    // A malformed id cannot match anything, so it is a 404.
    if (err.validationContext === 'params') {
      return new HttpError(404, `${req.routeOptions.config.resource ?? 'Resource'} not found`);
    }
    if (err.validationContext === 'body' && req.body === undefined) return new HttpError(400, NOT_JSON);
    if (err.validation.some((e) => e.instancePath === '' && e.keyword === 'minProperties')) {
      return new HttpError(400, 'Provide at least one field to change');
    }
    return new HttpError(400, 'Validation failed', fieldErrors(err.validation));
  }

  switch (err.code) {
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return new HttpError(400, NOT_JSON);
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
      return new HttpError(400, 'Request body is not valid JSON');
  }
  // Other client errors, such as a body that is too large or a bad URL.
  const status = err.statusCode;
  return status && status >= 400 && status < 500 ? new HttpError(status, err.message) : undefined;
}

export function errorHandler(err: FastifyError | HttpError, req: FastifyRequest, reply: FastifyReply): void {
  const known = toHttpError(err, req);
  if (!known) console.error(err);
  const { statusCode, message, details } = known ?? new HttpError(500, 'Internal server error');
  reply.status(statusCode).send({ error: { message, details } });
}
