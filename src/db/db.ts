import pg from "pg";

/**
 * The narrow database surface the app uses. Production runs on `pg`; tests run the same SQL on
 * embedded PostgreSQL (PGlite), so every query is exercised against a real Postgres engine.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** Runs `fn` in a transaction; rolls back if it throws. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// numeric/int8 arrive as strings: ids are u64 and amounts are i128, neither fits a JS number.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);

export function pgDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: 10, statement_timeout: 15_000 });
  const wrap = (client: pg.Pool | pg.PoolClient): Omit<Db, "tx" | "close"> => ({
    async query<T>(sql: string, params: readonly unknown[] = []) {
      const res = await client.query(sql, params as unknown[]);
      return res.rows as T[];
    },
  });
  const db: Db = {
    ...wrap(pool),
    async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inner: Db = {
          ...wrap(client),
          tx: (nested) => nested(inner),
          close: () => Promise.resolve(),
        };
        const result = await fn(inner);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  return db;
}
