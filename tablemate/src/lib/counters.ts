// Durable counters behind the spending cap. Postgres when DATABASE_URL is set; otherwise
// this process's memory, which is only right for a single long-running server.
import "server-only";

import { Pool } from "pg";

export interface Counters {
  /** Atomically add `amount` unless that would pass `cap`. Returns the new total, or null if refused. */
  add(key: string, amount: number, cap: number): Promise<number | null>;
  /** Correct a total after the fact; never refused, never below zero. */
  adjust(key: string, delta: number): Promise<number>;
}

export class MemoryCounters implements Counters {
  private totals = new Map<string, number>();

  async add(key: string, amount: number, cap: number) {
    const next = (this.totals.get(key) ?? 0) + amount;
    if (next > cap) return null;
    this.totals.set(key, next);
    return next;
  }

  async adjust(key: string, delta: number) {
    const next = Math.max(0, (this.totals.get(key) ?? 0) + delta);
    this.totals.set(key, next);
    return next;
  }
}

export class PostgresCounters implements Counters {
  private ready: Promise<void> | null = null;

  constructor(private pool: Pool) {}

  private init(): Promise<void> {
    this.ready ??= (async () => {
      const client = await this.pool.connect();
      try {
        // Serialize first-time creation across server instances.
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(7203115)");
        await client.query(
          `CREATE TABLE IF NOT EXISTS tablemate_counters (
             key text PRIMARY KEY, total bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`,
        );
        await client.query("DELETE FROM tablemate_counters WHERE updated_at < now() - interval '30 days'");
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })().catch((err) => {
      this.ready = null; // try again on the next request
      throw err;
    });
    return this.ready;
  }

  async add(key: string, amount: number, cap: number) {
    await this.init();
    const { rows } = await this.pool.query<{ total: string }>(
      `INSERT INTO tablemate_counters AS c (key, total) SELECT $1, $2::bigint WHERE $2::bigint <= $3::bigint
       ON CONFLICT (key) DO UPDATE SET total = c.total + $2::bigint, updated_at = now()
         WHERE c.total + $2::bigint <= $3::bigint
       RETURNING total`,
      [key, amount, cap],
    );
    return rows[0] ? Number(rows[0].total) : null;
  }

  async adjust(key: string, delta: number) {
    await this.init();
    const { rows } = await this.pool.query<{ total: string }>(
      `INSERT INTO tablemate_counters AS c (key, total) VALUES ($1, GREATEST(0, $2::bigint))
       ON CONFLICT (key) DO UPDATE SET total = GREATEST(0, c.total + $2::bigint), updated_at = now()
       RETURNING total`,
      [key, delta],
    );
    return Number(rows[0].total);
  }
}

let shared: Counters | null = null;

/** Null when deployed on Vercel without a database: memory there resets and isn't shared, so no cap would hold. */
export function counters(): Counters | null {
  if (shared) return shared;
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 8_000 });
    pool.on("error", (err) => console.error("Database connection dropped", err));
    shared = new PostgresCounters(pool);
  } else if (process.env.VERCEL) {
    return null;
  } else {
    shared = new MemoryCounters();
  }
  return shared;
}
