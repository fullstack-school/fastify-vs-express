import type { Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from 'node:zlib';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from './errors.ts';

export const BODY_LIMIT = 1024 * 1024;

const decompressors = new Map<string, () => Transform>([
  ['gzip', () => createGunzip()],
  ['deflate', () => createInflate()],
  ['br', () => createBrotliDecompress()],
  ['zstd', () => createZstdDecompress()],
]);

/** Parses JSON bodies, compressed or not. Any other body is left unread and `req.body` undefined. */
export function parseJsonBodies(app: FastifyInstance): void {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, async (req: FastifyRequest, body: Buffer) => {
    if (body.length === 0) return {};
    const charset = /;\s*charset="?([^\s;"]+)/i.exec(req.headers['content-type'] ?? '')?.[1];
    try {
      return JSON.parse(new TextDecoder(charset).decode(body));
    } catch {
      throw new HttpError(400, 'Request body is not valid JSON');
    }
  });
  app.addContentTypeParser('*', async () => undefined);

  app.addHook('preParsing', async (req, reply, payload) => {
    const encoding = (req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding === 'identity') return payload;
    const createDecompressor = decompressors.get(encoding);
    if (!createDecompressor) throw new HttpError(415, `Unsupported content encoding "${encoding}"`);

    // Fastify checks receivedEncodedLength against Content-Length, and the output against the body limit.
    const stream = Object.assign(createDecompressor(), { receivedEncodedLength: 0 });
    payload.on('data', (chunk: Buffer) => {
      stream.receivedEncodedLength += chunk.length;
    });
    // Fastify stops listening once it has answered; a later error would otherwise crash the process.
    stream.on('error', () => {});
    reply.raw.once('close', () => stream.destroy());
    return payload.pipe(stream);
  });
}
