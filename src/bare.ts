// One route that returns {"hello":"world"}: the framework and nothing else. node src/bare.ts express|express-no-etag|fastify
import express from 'express';
import Fastify from 'fastify';

const port = Number(process.env.PORT);
if (process.argv[2] === 'fastify') {
  const app = Fastify();
  app.get('/', async () => ({ hello: 'world' }));
  await app.listen({ port, host: '::' });
} else {
  const app = express();
  if (process.argv[2] === 'express-no-etag') app.disable('etag');
  app.get('/', (_req, res) => {
    res.json({ hello: 'world' });
  });
  app.listen(port);
}
