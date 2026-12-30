import type { FastifyError, FastifyRequest, FastifyServerOptions } from 'fastify';
import type { FastifySchemaValidationError } from 'fastify/types/schema.js';
import { HttpError, type FieldError } from './errors.ts';

type AjvOptions = NonNullable<NonNullable<FastifyServerOptions['ajv']>['customOptions']>;

/** A keyword that replaces a string with a cleaned-up value, in place. */
const rewrite = (keyword: string, change: (value: string) => string | null, before?: string) => ({
  keyword,
  type: 'string' as const,
  schemaType: 'boolean' as const,
  modifying: true,
  errors: false,
  before,
  compile: () => (value: string, context?: { parentData: any; parentDataProperty: string | number }) => {
    if (context) context.parentData[context.parentDataProperty] = change(value);
    return true;
  },
});

export const ajvOptions: AjvOptions = {
  // Fastify's defaults drop unknown fields and convert types; this API refuses both.
  removeAdditional: false,
  coerceTypes: false,
  // Report every invalid field, not just the first.
  allErrors: true,
  // Attaches the failing schema to each error, which is where `messages` is read from.
  verbose: true,
  keywords: [
    // These two run before the length and pattern checks, and `blankToNull` after them. Ajv runs
    // `allOf`, `anyOf` and `enum` before all of these, so those would see the original value.
    rewrite('trim', (value) => value.trim(), 'maxLength'),
    rewrite('lowercase', (value) => value.toLowerCase(), 'maxLength'),
    rewrite('blankToNull', (value) => value || null),
    // Error messages by failing keyword, e.g. `messages: { pattern: 'Must be ...' }`.
    { keyword: 'messages', schemaType: 'object' },
  ],
};

/** Trimmed, non-empty text. Postgres text cannot hold NUL, so it is refused here. */
export const text = <const Max extends number>(maxLength: Max) =>
  ({
    type: 'string',
    trim: true,
    minLength: 1,
    maxLength,
    pattern: '^[^\\0]*$',
    messages: { minLength: 'Must not be empty', pattern: 'Must not contain null characters' },
  }) as const;

/** Like `text`, but must match a pattern. The pattern itself must rule out NUL. */
export const patternedText = <const Max extends number>(maxLength: Max, pattern: string, message: string) =>
  ({ ...text(maxLength), pattern, messages: { minLength: 'Must not be empty', pattern: message } }) as const;

// Stricter than `format: 'email'`, which allows addresses like a@b.
const EMAIL =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+\-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export const isEmail = (value: string) => EMAIL.test(value);

export const email = patternedText(254, EMAIL.source, 'Must be a valid email address');

/** Optional notes; null or blank clears them. */
export const notes = {
  type: 'string',
  nullable: true,
  trim: true,
  maxLength: 5000,
  pattern: '^[^\\0]*$',
  blankToNull: true,
  messages: { pattern: 'Must not contain null characters' },
} as const;

const DATE_MESSAGE = 'Must be a real date in YYYY-MM-DD format, 1900-01-01 or later';

export const date = {
  type: 'string',
  format: 'date',
  pattern: '^(19|[2-9]\\d)',
  messages: { format: DATE_MESSAGE, pattern: DATE_MESSAGE },
} as const;

/** Not `format: 'uuid'`, which also allows a `urn:uuid:` prefix that Postgres refuses. */
export const uuid = <const Message extends string>(message: Message) =>
  ({
    type: 'string',
    pattern: '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
    messages: { pattern: message },
  }) as const;

/** Path parameters of a single resource. A malformed id cannot match anything, so it is a 404. */
export const idParams = <const Resource extends string>(resource: Resource) =>
  ({
    type: 'object',
    required: ['id'],
    properties: { id: uuid(`${resource} not found`) },
  }) as const;

/** For PATCH bodies: refuses an empty object. */
export const atLeastOneField = {
  minProperties: 1,
  messages: { minProperties: 'Provide at least one field to change' },
} as const;

/** `verbose` adds the schema that failed to each error. */
type SchemaError = FastifySchemaValidationError & { parentSchema?: { messages?: Record<string, string> } };

function describe({ keyword, instancePath, params, message, parentSchema }: SchemaError): string {
  const custom = parentSchema?.messages?.[keyword];
  if (custom) return custom;
  if (keyword === 'type' && instancePath === '') return 'Request body must be a JSON object';
  if (keyword === 'required') return 'Required';
  if (keyword === 'additionalProperties') return 'Unknown field';
  if (keyword === 'enum') return `Must be one of: ${(params.allowedValues as string[]).join(', ')}`;
  return message ? message.charAt(0).toUpperCase() + message.slice(1) : 'Invalid value';
}

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
function fieldErrors(errors: SchemaError[]): FieldError[] {
  const messages = new Map<string, string>();
  for (const error of errors) {
    const path = error.instancePath.split('/').slice(1);
    const property = error.params.missingProperty ?? error.params.additionalProperty;
    if (property !== undefined) path.push(String(property));
    const field = path.join('.');
    if (!messages.has(field)) messages.set(field, describe(error));
  }
  return [...messages].map(([field, message]) => ({ field, message }));
}

/** Turns Fastify's validation error into the API's own. */
export function validationFailure(err: FastifyError, request: FastifyRequest): HttpError {
  const details = fieldErrors(err.validation ?? []);
  if (err.validationContext === 'params') return new HttpError(404, details[0]?.message ?? 'Not found');
  if (err.validationContext === 'body') {
    // The body is undefined when it is missing or not sent as JSON.
    if (request.body === undefined) {
      return new HttpError(400, 'Request body must be JSON, sent with Content-Type: application/json');
    }
    // An error about the body as a whole has no field to name.
    const whole = details.find(({ field }) => field === '');
    if (whole) return new HttpError(400, whole.message);
  }
  return new HttpError(400, 'Validation failed', details);
}
