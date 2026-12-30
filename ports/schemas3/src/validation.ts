import type { FastifySchemaValidationError, FastifyServerOptions } from 'fastify';
import type { FieldError } from './errors.ts';

const EMAIL = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export const isEmail = (value: string) => EMAIL.test(value);

// Named apart from Ajv's own `email` and `uuid`, which accept addresses and ids that these refuse.
// Phone and postcode formats vary by country, so those only catch obvious mistakes.
const formats = {
  'email-address': EMAIL,
  id: /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i,
  phone: /^\+?[\d\s().\/-]+((ext\.?|x|#)\s*\d+)?$/i,
  'five-digits': (value: string) => value.replace(/\D/g, '').length >= 5,
  postcode: /^[a-z\d][a-z\d -]*[a-z\d]$/i,
};

const FORMAT_MESSAGES: Record<string, string> = {
  'email-address': 'Must be a valid email address',
  id: 'Must be a valid id',
  phone: 'Must be a valid phone number',
  'five-digits': 'Must have at least 5 digits',
  postcode: 'Must be a valid postcode',
  date: 'Must be a real date in YYYY-MM-DD format',
};

export const ajv: FastifyServerOptions['ajv'] = {
  customOptions: {
    // Refuse wrong types and unknown fields instead of quietly converting or dropping them.
    coerceTypes: false,
    removeAdditional: false,
    // Report every invalid field. The body size limit bounds the work.
    allErrors: true,
    formats,
    keywords: [
      {
        // `trim: true` trims the value before its length, pattern and format are checked.
        keyword: 'trim',
        type: 'string',
        schemaType: 'boolean',
        before: 'maxLength',
        modifying: true,
        errors: false,
        validate: (
          enabled: boolean,
          value: string,
          _schema: unknown,
          context?: { parentData: any; parentDataProperty: string | number },
        ) => {
          if (enabled && context) context.parentData[context.parentDataProperty] = value.trim();
          return true;
        },
      },
    ],
  },
};

// Postgres text cannot hold NUL.
const NO_NUL = '^[^\\0]*$';

/** Trimmed, non-empty text. */
export const text = (maxLength: number) =>
  ({ type: 'string', trim: true, minLength: 1, maxLength, pattern: NO_NUL }) as const;

export const email = { ...text(254), format: 'email-address' } as const;

/** Optional notes. Null or blank clears them; handlers store blank as null. */
export const notes = { type: 'string', nullable: true, trim: true, maxLength: 5000, pattern: NO_NUL } as const;

export const date = { type: 'string', format: 'date', formatMinimum: '1900-01-01' } as const;

export const id = { type: 'string', format: 'id' } as const;

/** A malformed id cannot match anything, so the error handler answers 404 for these. */
export const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id },
} as const;

export const errorResponse = {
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

function errorMessage({ keyword, params, message }: FastifySchemaValidationError): string {
  switch (keyword) {
    case 'required':
      return 'Is required';
    case 'additionalProperties':
      return 'Unknown field';
    case 'format':
      return FORMAT_MESSAGES[String(params.format)] ?? 'Is not valid';
    case 'formatMinimum':
      return `Must be ${params.limit} or later`;
    case 'pattern':
      return 'Must not contain null characters';
    case 'minLength':
      return params.limit === 1 ? 'Must not be empty' : `Must be at least ${params.limit} characters`;
    case 'maxLength':
      return `Must be at most ${params.limit} characters`;
    case 'minItems':
      return params.limit === 1 ? 'Must have at least one item' : `Must have at least ${params.limit} items`;
    case 'maxItems':
      return `Must have at most ${params.limit} items`;
    case 'minimum':
      return `Must be at least ${params.limit}`;
    case 'maximum':
      return `Must be at most ${params.limit}`;
    case 'enum':
      return `Must be one of: ${(params.allowedValues as unknown as string[]).join(', ')}`;
    case 'type':
      return params.type === 'integer' ? 'Must be a whole number' : `Must be of type ${params.type}`;
    default:
      return message ?? 'Is not valid';
  }
}

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
export function fieldErrors(errors: FastifySchemaValidationError[]): FieldError[] {
  const byField = new Map<string, string>();
  for (const error of errors) {
    const path = error.instancePath.split('/').slice(1);
    // These are reported on the object, but are about one of its fields.
    const property = error.params.missingProperty ?? error.params.additionalProperty;
    if (property !== undefined) path.push(String(property));
    const field = path.join('.');
    if (!byField.has(field)) byField.set(field, errorMessage(error));
  }
  return [...byField].map(([field, message]) => ({ field, message }));
}
