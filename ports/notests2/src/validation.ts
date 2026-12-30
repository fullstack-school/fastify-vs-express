import type { FastifySchemaValidationError, FastifyServerOptions } from 'fastify';
import { HttpError, type FieldError } from './errors.ts';

type AjvOptions = NonNullable<NonNullable<FastifyServerOptions['ajv']>['customOptions']>;
type StringContext = { parentData: Record<string | number, unknown>; parentDataProperty: string | number };

/** A keyword that rewrites a string in place, before its length, pattern and enum are checked. */
const stringTransform = (keyword: string, transform: (value: string) => string) => ({
  keyword,
  type: 'string' as const,
  schemaType: 'boolean' as const,
  before: 'maxLength',
  modifying: true,
  errors: false,
  validate(enabled: boolean, value: string, _schema?: unknown, ctx?: StringContext) {
    if (enabled && ctx) ctx.parentData[ctx.parentDataProperty] = transform(value);
    return true;
  },
});

export const ajvOptions: AjvOptions = {
  // Fastify's defaults would convert wrong types and silently drop unknown fields.
  coerceTypes: false,
  removeAdditional: false,
  // Report every invalid field. The body size limit bounds how many there can be.
  allErrors: true,
  allowUnionTypes: true,
  // Gives errors their `parentSchema`, which is where `errorMessage` is read from.
  verbose: true,
  keywords: [
    stringTransform('trim', (value) => value.trim()),
    stringTransform('lowercase', (value) => value.toLowerCase()),
    // Not a check: maps keywords of the same schema to the message shown when they fail.
    { keyword: 'errorMessage', schemaType: 'object' },
  ],
};

export const EMAIL_MAX_LENGTH = 254;
// Stricter than Ajv's `email` format, which allows characters like ! and / in the local part.
export const EMAIL_PATTERN =
  "^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+\\-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$";

// Not Ajv's `uuid` format: that also allows a `urn:uuid:` prefix, which Postgres rejects.
const UUID_PATTERN = '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';

// Postgres text cannot hold NUL.
const NO_NUL = { pattern: '^[^\\u0000]*$', errorMessage: { pattern: 'Must not contain null characters' } } as const;

/** Trimmed, non-empty text. */
export const text = <const N extends number>(maxLength: N) =>
  ({ type: 'string', trim: true, minLength: 1, maxLength, ...NO_NUL }) as const;

export const email = {
  type: 'string',
  trim: true,
  minLength: 1,
  maxLength: EMAIL_MAX_LENGTH,
  pattern: EMAIL_PATTERN,
  errorMessage: { pattern: 'Must be a valid email address' },
} as const;

/** Optional notes; null or blank clears them, so store them through `blankToNull`. */
export const notes = { type: ['string', 'null'], trim: true, maxLength: 5000, ...NO_NUL } as const;

export const blankToNull = (value: string | null | undefined) => value || null;

const dateRules = {
  format: 'date',
  formatMinimum: '1900-01-01',
  errorMessage: {
    type: 'Must be a real date in YYYY-MM-DD format',
    format: 'Must be a real date in YYYY-MM-DD format',
    formatMinimum: 'Must be 1900-01-01 or later',
  },
} as const;
export const date = { type: 'string', ...dateRules } as const;
export const nullableDate = { type: ['string', 'null'], ...dateRules } as const;

export const clientId = {
  type: 'string',
  pattern: UUID_PATTERN,
  errorMessage: { pattern: 'Must be a client id' },
} as const;

/** Path params with an `id`. A malformed id cannot match anything, so it is a 404. */
export const idParams = (resource: string) =>
  ({
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', pattern: UUID_PATTERN, errorMessage: { pattern: `${resource} not found` } },
    },
  }) as const;

/** For PATCH bodies: at least one field must be given. */
export const atLeastOneField = {
  minProperties: 1,
  errorMessage: { minProperties: 'Provide at least one field to change' },
} as const;

const TYPE_NAMES: Record<string, string> = {
  string: 'a string',
  'string,null': 'a string or null',
  integer: 'a whole number',
  array: 'an array',
  object: 'an object',
};

function describe({ keyword, params, message = 'is invalid', parentSchema }: AjvError): string {
  const custom = parentSchema?.errorMessage?.[keyword];
  if (custom) return custom;
  if (keyword === 'required') return 'Is required';
  if (keyword === 'additionalProperties') return 'Unknown field';
  if (keyword === 'type') return `Must be ${TYPE_NAMES[String(params.type)] ?? params.type}`;
  if (keyword === 'enum') return `Must be one of: ${(params.allowedValues as string[]).join(', ')}`;
  if (keyword === 'minLength' && params.limit === 1) return 'Must not be empty';
  // Ajv's own wording, such as "must be >= 1".
  return message.replace('must NOT', 'must not').replace(/^./, (first) => first.toUpperCase());
}

// Fastify's type leaves out what Ajv adds in verbose mode.
type AjvError = FastifySchemaValidationError & { parentSchema?: { errorMessage?: Record<string, string> } };

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
function fieldErrors(errors: AjvError[]): FieldError[] {
  const messages = new Map<string, string>();
  for (const error of errors) {
    const path = error.instancePath.split('/').slice(1);
    const property = error.params.missingProperty ?? error.params.additionalProperty;
    if (typeof property === 'string') path.push(property);
    const field = path.join('.');
    if (!messages.has(field)) messages.set(field, describe(error));
  }
  return [...messages].map(([field, message]) => ({ field, message }));
}

export function validationError(errors: FastifySchemaValidationError[], part: string): HttpError {
  const details = fieldErrors(errors);
  if (part === 'params') return new HttpError(404, details[0]?.message ?? 'Not found');
  const empty = errors.find((error) => error.keyword === 'minProperties');
  if (empty) return new HttpError(400, describe(empty));
  return new HttpError(400, 'Validation failed', details);
}
