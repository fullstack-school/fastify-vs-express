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

/** Replaces errors raised by Fastify itself where this API has its own wording or status. */
function translate(err: FastifyError | HttpError, req: FastifyRequest): FastifyError | HttpError {
  const code = 'code' in err ? err.code : undefined;
  if (code === 'FST_ERR_CTP_INVALID_JSON_BODY') return new HttpError(400, 'Request body is not valid JSON');
  if (
    code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ||
    code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
    // Fastify validates a missing body as if it were null.
    ('validationContext' in err && err.validationContext === 'body' && req.body === undefined)
  ) {
    return new HttpError(400, 'Request body must be JSON, sent with Content-Type: application/json');
  }
  return err;
}

export function errorHandler(error: FastifyError | HttpError, req: FastifyRequest, reply: FastifyReply): void {
  const err = translate(error, req);
  const status = err.statusCode ?? 500;
  if (status >= 400 && status < 500) {
    const details = err instanceof HttpError ? err.details : undefined;
    reply.code(status).send({ error: { message: err.message, details } });
    return;
  }
  console.error(err);
  reply.code(500).send({ error: { message: 'Internal server error' } });
}
