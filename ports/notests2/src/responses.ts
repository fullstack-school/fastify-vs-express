// Building blocks for response schemas. Fields missing from a response schema are never sent.

export const id = { type: 'string', format: 'uuid' } as const;
export const timestamp = { type: 'string', format: 'date-time' } as const;
export const nullableString = { type: ['string', 'null'] } as const;

const error = {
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

/** The error responses any route can give; spread into its `response` schema. */
export const errorResponses = { '4xx': error, '5xx': error } as const;
