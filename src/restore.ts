// #region restore
import compress from '@fastify/compress';
import etag from '@fastify/etag';
import type { FastifyInstance } from 'fastify';

/** What Express did without being asked. Call it before you register any route. */
export function keepExpressExtras(app: FastifyInstance) {
  app.register(etag, { weak: true }); // ETag on every response, 304 for If-None-Match
  app.register(compress, { globalCompression: false }); // unpacks gzipped request bodies
}
// #endregion
