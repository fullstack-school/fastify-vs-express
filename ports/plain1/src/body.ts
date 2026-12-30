import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.ts';

/**
 * Parses a JSON body. Used instead of Fastify's parser, which refuses `__proto__` and `constructor`
 * keys with its own errors; here the strict schemas report them like any other unknown field.
 */
export async function parseJson(request: FastifyRequest, body: string): Promise<unknown> {
  const encoding = request.headers['content-encoding'];
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new HttpError(415, 'Compressed request bodies are not supported');
  }
  if (body === '') return undefined;

  let value: unknown;
  try {
    value = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    // Reported below.
  }
  if (typeof value !== 'object' || value === null) throw new HttpError(400, 'Request body is not valid JSON');
  return value;
}
