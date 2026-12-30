import type { FastifySchemaValidationError, FastifyServerOptions } from 'fastify';
import { HttpError, type FieldError } from './errors.ts';

// Schemas here use two keywords of our own, registered in `ajvOptions`:
// - `transform`: 'trim' and/or 'toLowerCase', applied before the string's other rules are checked.
// - `messages`: the error message to give when a rule fails, by keyword.

const GUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

// Stricter than Ajv's `email` format, which allows characters like ! and / before the @.
const EMAIL =
  "^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+\\-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$";
const EMAIL_MAX_LENGTH = 254;
const emailPattern = new RegExp(EMAIL);

// Postgres text cannot hold NUL, so it is refused here.
const NO_NUL = '^[^\\u0000]*$';
const NO_NUL_MESSAGE = 'Must not contain null characters';

/** Trimmed, non-empty text. */
export const text = <const N extends number>(maxLength: N) =>
  ({
    type: 'string',
    transform: ['trim'],
    minLength: 1,
    maxLength,
    pattern: NO_NUL,
    messages: { minLength: 'Must not be empty', pattern: NO_NUL_MESSAGE },
  }) as const;

export const email = {
  type: 'string',
  transform: ['trim'],
  minLength: 1,
  maxLength: EMAIL_MAX_LENGTH,
  pattern: EMAIL,
  messages: { minLength: 'Must not be empty', pattern: 'Must be a valid email address' },
} as const;

export const isEmail = (value: string) => value.length <= EMAIL_MAX_LENGTH && emailPattern.test(value);

/** Optional notes; null or blank clears them. Pass the value through `blankToNull` before saving it. */
export const notes = {
  type: 'string',
  nullable: true,
  transform: ['trim'],
  maxLength: 5000,
  pattern: NO_NUL,
  messages: { pattern: NO_NUL_MESSAGE },
} as const;

export const blankToNull = (value: string | null | undefined) => value || null;

const DATE_MESSAGE = 'Must be a real date in YYYY-MM-DD format';

export const date = {
  type: 'string',
  format: 'date',
  allOf: [{ pattern: '^(?:19|[2-9]\\d)', messages: { pattern: 'Must be 1900-01-01 or later' } }],
  messages: { type: DATE_MESSAGE, format: DATE_MESSAGE },
} as const;

// Not `format: 'uuid'`, which also allows a `urn:uuid:` prefix that Postgres refuses.
export const guid = <const M extends string>(message: M) =>
  ({ type: 'string', pattern: GUID, messages: { pattern: message } }) as const;

/** Path parameters. A malformed id cannot match anything, so it is reported as a 404. */
export const idParams = <const R extends string>(resource: R) =>
  ({
    type: 'object',
    required: ['id'],
    properties: { id: guid(`${resource} not found`) },
  }) as const;

type Transform = 'trim' | 'toLowerCase';

export const ajvOptions: NonNullable<FastifyServerOptions['ajv']> = {
  customOptions: {
    // Fastify's defaults would convert wrong types and drop unknown fields; both are errors here.
    coerceTypes: false,
    removeAdditional: false,
    // Report every invalid field, not just the first.
    allErrors: true,
    // Gives the error formatter access to `messages`.
    verbose: true,
  },
  onCreate(ajv) {
    ajv.addKeyword('messages');
    ajv.addKeyword({
      keyword: 'transform',
      type: 'string',
      before: 'maxLength',
      modifying: true,
      errors: false,
      validate(transforms: Transform[], value: string, _schema: unknown, context: any) {
        for (const transform of transforms) value = value[transform]();
        context.parentData[context.parentDataProperty] = value;
        return true;
      },
    });
  },
};

// With `verbose`, Ajv adds the schema that failed.
type ValidationError = FastifySchemaValidationError & {
  parentSchema?: { type?: string; nullable?: boolean; messages?: Record<string, string> };
};

const TYPE_NAMES: Record<string, string> = {
  array: 'an array',
  integer: 'a whole number',
  object: 'an object',
  string: 'a string',
};

function messageFor({ keyword, params, parentSchema, message }: ValidationError): string {
  const custom = parentSchema?.messages?.[keyword];
  if (custom) return custom;
  switch (keyword) {
    case 'type': {
      const type = parentSchema?.type ?? '';
      return `Must be ${TYPE_NAMES[type] ?? type}${parentSchema?.nullable ? ' or null' : ''}`;
    }
    case 'required':
      return 'Required';
    case 'additionalProperties':
      return 'Unknown field';
    case 'enum':
      return `Must be one of: ${(params.allowedValues as unknown[]).join(', ')}`;
    case 'minLength':
      return `Must be at least ${params.limit} characters`;
    case 'maxLength':
      return `Must be at most ${params.limit} characters`;
    case 'minimum':
      return `Must be at least ${params.limit}`;
    case 'maximum':
      return `Must be at most ${params.limit}`;
    case 'maxItems':
      return `Must have at most ${params.limit} items`;
    default:
      return message ?? 'Invalid value';
  }
}

/** Names nested fields like `line_items.0.quantity`. */
function fieldFor({ instancePath, params }: ValidationError): string {
  const path = instancePath
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
  const child = params.missingProperty ?? params.additionalProperty;
  if (child !== undefined) path.push(String(child));
  return path.join('.');
}

/** Turns Ajv's errors into this API's error format, with at most one error per field. */
export function schemaErrorFormatter(errors: ValidationError[], part: string): Error {
  const first = errors[0]!;
  if (part === 'params') return new HttpError(404, messageFor(first));
  // An empty PATCH is about the body as a whole, so there is no field to name.
  if (first.keyword === 'minProperties') return new HttpError(400, messageFor(first));

  // Ajv checks `allOf` first, but it holds secondary rules, so a field's other errors take priority.
  const secondary = (error: ValidationError) => Number(error.schemaPath.includes('/allOf/'));
  const byField = new Map<string, string>();
  for (const error of errors.toSorted((a, b) => secondary(a) - secondary(b))) {
    const field = fieldFor(error);
    if (!byField.has(field)) byField.set(field, messageFor(error));
  }
  const details: FieldError[] = [...byField].map(([field, message]) => ({ field, message }));
  return new HttpError(400, 'Validation failed', details);
}

/** Goes with `minProperties: 1` on PATCH bodies. */
export const noChangesMessage = { minProperties: 'Provide at least one field to change' } as const;
