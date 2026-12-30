import type { FastifyServerOptions } from 'fastify';
import type { FastifySchemaValidationError } from 'fastify/types/schema.js';
import type { FieldError } from './errors.ts';

type DataContext = { parentData: Record<string | number, unknown>; parentDataProperty: string | number };

/**
 * Input is refused rather than repaired: Fastify's defaults would drop unknown fields and
 * convert types. PATCH also relies on this, as it uses the body's keys as column names.
 */
export const ajvOptions: FastifyServerOptions['ajv'] = {
  customOptions: {
    removeAdditional: false,
    coerceTypes: false,
    allErrors: true,
    verbose: true, // Puts the failing schema on each error, for `messages`.
  },
  onCreate(ajv) {
    // `trim: true` trims a string in place, before its length and pattern are checked.
    ajv.addKeyword({
      keyword: 'trim',
      type: 'string',
      schemaType: 'boolean',
      before: 'maxLength',
      modifying: true,
      errors: false,
      validate(trim: boolean, value: string, _schema: unknown, context?: DataContext) {
        if (trim && context) context.parentData[context.parentDataProperty] = value.trim();
        return true;
      },
    });
    // `messages: { <keyword>: <text> }` replaces Ajv's message when that keyword fails.
    ajv.addKeyword({ keyword: 'messages', schemaType: 'object' });
  },
};

const NO_NUL = '^[^\\u0000]*$';
const NUL_MESSAGE = 'Must not contain null characters';

/** Trimmed, non-empty text. Postgres text cannot hold NUL, so it is refused here. */
export const text = (maxLength: number) => ({
  type: 'string',
  trim: true,
  minLength: 1,
  maxLength,
  pattern: NO_NUL,
  messages: { minLength: 'Must not be empty', pattern: NUL_MESSAGE },
});

/** Like `text`, but in a format given by a pattern (which must not match NUL). */
export const formattedText = (maxLength: number, pattern: string, message: string) => ({
  ...text(maxLength),
  pattern,
  messages: { minLength: 'Must not be empty', pattern: message },
});

const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = "^(?!\\.)(?!.*\\.\\.)[\\w'+\\-.]*[\\w+\\-]@([a-zA-Z\\d][a-zA-Z\\d\\-]*\\.)+[a-zA-Z]{2,}$";
const emailRegExp = new RegExp(EMAIL_PATTERN, 'u');

export const email = formattedText(EMAIL_MAX_LENGTH, EMAIL_PATTERN, 'Must be a valid email address');

export const isEmail = (value: string) => value.length <= EMAIL_MAX_LENGTH && emailRegExp.test(value);

/** Optional notes; null or blank clears them (see `blankToNull`). */
export const notes = {
  type: 'string',
  nullable: true,
  trim: true,
  maxLength: 5000,
  pattern: NO_NUL,
  messages: { pattern: NUL_MESSAGE },
};

export const blankToNull = (value: string | null | undefined) => value || null;

export const date = {
  type: 'string',
  format: 'date',
  formatMinimum: '1900-01-01',
  messages: {
    format: 'Must be a real date in YYYY-MM-DD format',
    formatMinimum: 'Must be 1900-01-01 or later',
  },
};

/** Not `format: 'uuid'`, which also allows a `urn:uuid:` prefix that Postgres rejects. */
export const uuid = (message: string) => ({
  type: 'string',
  pattern: '^[\\da-fA-F]{8}(-[\\da-fA-F]{4}){3}-[\\da-fA-F]{12}$',
  messages: { pattern: message },
});

export type IdParams = { id: string };
export const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: uuid('Must be an id') },
};

declare module 'fastify' {
  interface FastifyContextConfig {
    /** What `:id` refers to, for the 404 when it is malformed. */
    resource?: string;
  }
}

function describe(error: FastifySchemaValidationError): [field: string, message: string] {
  const path = error.instancePath.split('/').slice(1);
  const { params } = error;
  if (error.keyword === 'additionalProperties') {
    return [[...path, params.additionalProperty].join('.'), 'Unknown field'];
  }
  if (error.keyword === 'required') return [[...path, params.missingProperty].join('.'), 'Is required'];

  const { parentSchema } = error as { parentSchema?: { messages?: Record<string, string> } };
  const message = parentSchema?.messages?.[error.keyword] ?? error.message ?? 'is invalid';
  return [path.join('.'), message.charAt(0).toUpperCase() + message.slice(1)];
}

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
export function fieldErrors(validation: FastifySchemaValidationError[]): FieldError[] {
  const errors = new Map<string, string>();
  for (const [field, message] of validation.map(describe)) {
    if (!errors.has(field)) errors.set(field, message);
  }
  return [...errors].map(([field, message]) => ({ field, message }));
}
