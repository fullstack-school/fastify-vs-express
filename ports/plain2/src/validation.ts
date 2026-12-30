import { z } from 'zod';
import { HttpError, type FieldError } from './errors.ts';

/** Trimmed, non-empty text. Postgres text cannot hold NUL, so it is refused here. */
export const text = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1, 'Must not be empty')
    .max(maxLength)
    .refine((value) => !value.includes('\0'), 'Must not contain null characters');

export const email = text(254).pipe(z.email('Must be a valid email address'));

/** Optional notes; null or blank clears them. */
export const notes = z
  .string()
  .trim()
  .max(5000)
  .refine((value) => !value.includes('\0'), 'Must not contain null characters')
  .nullable()
  .transform((value) => value || null);

export const date = z.iso
  .date('Must be a real date in YYYY-MM-DD format')
  .refine((value) => value >= '1900-01-01', 'Must be 1900-01-01 or later');

/** Lists at most one error per field, naming nested fields like `line_items.0.quantity`. */
function fieldErrors(issues: z.core.$ZodIssue[]): FieldError[] {
  const errors = new Map<string, string>();
  const add = (path: PropertyKey[], message: string) => {
    const field = path.join('.');
    if (!errors.has(field)) errors.set(field, message);
  };
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) add([...issue.path, key], 'Unknown field');
    } else {
      add(issue.path, issue.message);
    }
  }
  return [...errors].map(([field, message]) => ({ field, message }));
}

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new HttpError(400, 'Validation failed', fieldErrors(result.error.issues));
}

/** Parses a JSON request body, which must be an object or array. An empty one counts as `{}`. */
export function parseJson(body: string): object {
  if (body === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    // Refused below, like any other body that is not an object or array.
  }
  if (typeof value !== 'object' || value === null) throw new HttpError(400, 'Request body is not valid JSON');
  return value;
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  // The body is undefined when it is missing or not sent as JSON.
  if (body === undefined) {
    throw new HttpError(400, 'Request body must be JSON, sent with Content-Type: application/json');
  }
  return parse(schema, body);
}

/** Like parseBody, for PATCH: at least one field must be given. */
export function parseChanges<T extends z.ZodType<object>>(schema: T, body: unknown): z.output<T> {
  const changes = parseBody(schema, body);
  if (Object.keys(changes).length === 0) throw new HttpError(400, 'Provide at least one field to change');
  return changes;
}

/** Checks an id from the path. A malformed id cannot match anything, so it is a 404. */
export function parseId(value: unknown, resource: string): string {
  const result = z.guid().safeParse(value);
  if (!result.success) throw new HttpError(404, `${resource} not found`);
  return result.data;
}
