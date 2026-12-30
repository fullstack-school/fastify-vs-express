import { Ajv, type ErrorObject, type FuncKeywordDefinition, type Options } from 'ajv';
import type { FastifySchema, FastifySchemaCompiler } from 'fastify';
import type { FastifySchemaValidationError } from 'fastify/types/schema.js';
import { HttpError, type FieldError } from './errors.ts';

const EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const EMAIL_MAX_LENGTH = 254;

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  // An impossible day such as 02-30 is either invalid or rolls over into the next month.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** The values `format` can take in request schemas, and what to say when one does not match. */
const FORMATS: Record<string, { validate: RegExp | ((value: string) => boolean); message: string }> = {
  email: { validate: EMAIL, message: 'Must be a valid email address' },
  uuid: { validate: /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i, message: 'Must be a client id' }, // Ids in paths get a 404 instead.
  digits: { validate: /^\d+$/, message: 'Must be a whole number' },
  date: { validate: isDate, message: 'Must be a real date in YYYY-MM-DD format, 1900-01-01 or later' },
  // Phone and postcode formats vary by country, so these only catch obvious mistakes.
  phone: {
    validate: (value) =>
      /^\+?[\d\s().\/-]+((ext\.?|x|#)\s*\d+)?$/i.test(value) && value.replace(/\D/g, '').length >= 5,
    message: 'Must be a valid phone number with at least 5 digits',
  },
  postcode: { validate: /^[a-z\d][a-z\d -]*[a-z\d]$/i, message: 'Must be a valid postcode' },
};

/** `trim: true` trims a string before its other keywords are checked; the handler gets the trimmed value. */
const trim: FuncKeywordDefinition = {
  keyword: 'trim',
  type: 'string',
  schemaType: 'boolean',
  modifying: true,
  before: 'maxLength',
  errors: false,
  validate: (enabled: boolean, value: string, _schema: unknown, ctx: any) => {
    if (enabled) ctx.parentData[ctx.parentDataProperty] = value.trim();
    return true;
  },
};

const ajvOptions: Options = {
  allErrors: true,
  verbose: true, // Puts the offending value in each error, to recognise a missing body.
  useDefaults: true,
  formats: Object.fromEntries(Object.entries(FORMATS).map(([name, { validate }]) => [name, validate])),
  keywords: [trim],
};

// Fastify's default Ajv converts types and drops unknown fields. Here JSON bodies must have the
// right types already; only URLs, where everything is a string, are converted.
const bodyAjv = new Ajv(ajvOptions);
const urlAjv = new Ajv({ ...ajvOptions, coerceTypes: true, strictTypes: false });

export const validatorCompiler: FastifySchemaCompiler<FastifySchema> = ({ schema, httpPart }) =>
  (httpPart === 'body' ? bodyAjv : urlAjv).compile(schema);

/** Trimmed, non-empty text. Postgres text cannot hold NUL, so it is refused here. */
export const text = <const N extends number>(maxLength: N) =>
  ({ type: 'string', trim: true, minLength: 1, maxLength, pattern: '^[^\\0]*$' }) as const;

export const email = { ...text(EMAIL_MAX_LENGTH), format: 'email' } as const;

export const isEmail = (value: string) => value.length <= EMAIL_MAX_LENGTH && EMAIL.test(value);

/** Optional notes; null or blank clears them, so store them as `notes || null`. */
export const notes = { type: 'string', nullable: true, trim: true, maxLength: 5000, pattern: '^[^\\0]*$' } as const;

/**
 * A whole number in a query string. The digits are checked before the conversion, which would
 * otherwise accept '0x10' and turn '1e400' into an Infinity that passes `maximum`.
 */
export const queryInteger = <const Min extends number, const Max extends number, const Default extends number>(
  minimum: Min,
  maximum: Max,
  defaultValue: Default,
) => ({ default: defaultValue, allOf: [{ format: 'digits' }, { type: 'integer', minimum, maximum }] }) as const;

export const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

function describe({ keyword, params }: ErrorObject): string {
  switch (keyword) {
    case 'required':
      return 'Required';
    case 'additionalProperties':
      return 'Unknown field';
    case 'type':
      if (params.type === 'integer') return 'Must be a whole number';
      return `Must be ${/^[aeiou]/.test(params.type) ? 'an' : 'a'} ${params.type}`;
    case 'enum':
      return `Must be one of: ${params.allowedValues.join(', ')}`;
    case 'format':
      return FORMATS[params.format]?.message ?? 'Invalid format';
    case 'pattern':
      return 'Must not contain null characters'; // The only use of `pattern`.
    case 'minLength':
      return params.limit === 1 ? 'Must not be empty' : `Must be at least ${params.limit} characters`;
    case 'maxLength':
      return `Must be at most ${params.limit} characters`;
    case 'minItems':
      return 'Must have at least one line item'; // The only use of `minItems`.
    case 'maxItems':
      return `Must have at most ${params.limit} items`;
    case 'minimum':
      return `Must be at least ${params.limit}`;
    case 'maximum':
      return `Must be at most ${params.limit}`;
    default:
      return 'Invalid value';
  }
}

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
function fieldErrors(errors: ErrorObject[]): FieldError[] {
  const messages = new Map<string, string>();
  for (const error of errors) {
    // instancePath is a JSON pointer; a missing or unknown field is reported on its parent.
    const path = error.instancePath.split('/').slice(1);
    const child = error.params.missingProperty ?? error.params.additionalProperty;
    if (child !== undefined) path.push(child);
    const field = path.join('.');
    if (!messages.has(field)) messages.set(field, describe(error));
  }
  return [...messages].map(([field, message]) => ({ field, message }));
}

/** Turns Ajv's errors into this API's. `resource` is what an id in the path refers to. */
export const schemaErrorFormatter =
  (resource?: string) =>
  (validationErrors: FastifySchemaValidationError[], httpPart: string): HttpError => {
    const errors = validationErrors as ErrorObject[];
    // A malformed id cannot match anything, so it is a 404.
    if (httpPart === 'params') return new HttpError(404, resource ? `${resource} not found` : 'Not found');
    // The body is null when it is missing or not sent as JSON.
    if (httpPart === 'body' && errors.some((error) => error.instancePath === '' && error.data === null)) {
      return new HttpError(400, 'Request body must be JSON, sent with Content-Type: application/json');
    }
    // Only PATCH bodies use minProperties.
    if (errors.some((error) => error.keyword === 'minProperties')) {
      return new HttpError(400, 'Provide at least one field to change');
    }
    return new HttpError(400, 'Validation failed', fieldErrors(errors));
  };
