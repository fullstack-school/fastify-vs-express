import { applySchema, createPool } from './db.ts';
import { databaseUrl } from './env.ts';

const pool = createPool(databaseUrl());
try {
  await applySchema(pool);
  console.log('Schema applied');
} finally {
  await pool.end();
}
