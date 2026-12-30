import { readFile } from 'node:fs/promises';
import pg from 'pg';

// DATE stays a 'YYYY-MM-DD' string; a JS Date would shift with the timezone.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);
// Counts and totals are bigint. Invoice creation caps totals at the safe integer range.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (err) => console.error('Idle database connection failed:', err));
  return pool;
}

export async function applySchema(pool: pg.Pool): Promise<void> {
  await pool.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
}

/**
 * Updates the given columns of a row, if the user owns it.
 * Table and column names go into the SQL as is, so they must come from code, never from input.
 */
export async function updateOwned(
  pool: pg.Pool,
  table: 'clients' | 'invoices',
  id: string,
  userId: string,
  changes: Record<string, unknown>,
): Promise<void> {
  const assignments = Object.keys(changes).map((column, i) => `${column} = $${i + 3}`);
  await pool.query(
    `UPDATE ${table} SET ${[...assignments, 'updated_at = now()'].join(', ')}
     WHERE id = $1 AND user_id = $2`,
    [id, userId, ...Object.values(changes)],
  );
}
