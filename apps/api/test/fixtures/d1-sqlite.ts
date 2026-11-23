// In-memory Cloudflare D1 stand-in for tests: Node's built-in SQLite (node:sqlite)
// behind the D1 binding API that drizzle-orm/d1 uses (prepare/bind/all/run/raw/first/batch).
// The database is created from the repository's own D1 migrations (packages/db/drizzle/d1).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { createDb, type Db } from "@zamrabooking/db";

const MIGRATIONS = new URL("../../../../packages/db/drizzle/d1/", import.meta.url);

type Value = string | number | bigint | null | Uint8Array;

function toSqlite(v: unknown): Value {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported");
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Date) throw new TypeError("D1_TYPE_ERROR: Type 'object' not supported (Date)");
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (v !== null && typeof v === "object" && !(v instanceof Uint8Array)) throw new TypeError(`D1_TYPE_ERROR: Type 'object' not supported`);
  return v as Value;
}

class Statement {
  constructor(private readonly sqlite: DatabaseSync, readonly query: string, private readonly params: Value[] = []) {}
  bind(...values: unknown[]) {
    if (values.length > 100) throw new Error("D1_ERROR: too many SQL variables (D1 allows 100 bound parameters)");
    return new Statement(this.sqlite, this.query, values.map(toSqlite));
  }
  private stmt() { return this.sqlite.prepare(this.query); }
  async all<T = Record<string, unknown>>() { return this.allSync<T>(); }
  // Synchronous like D1 itself: nothing else runs on the database in between.
  allSync<T = Record<string, unknown>>() {
    const s = this.stmt();
    const isReader = /^\s*(select|with|pragma|values)\b/i.test(this.query) || /\breturning\b/i.test(this.query);
    if (isReader) {
      const results = s.all(...this.params).map((r) => ({ ...r })) as T[];
      return { results, success: true, meta: { changes: 0 } };
    }
    const r = s.run(...this.params);
    return { results: [] as T[], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async run() { return this.all(); }
  async first<T = Record<string, unknown>>(col?: string) {
    const { results } = await this.all<Record<string, unknown>>();
    const row = results[0];
    return (row ? (col ? row[col] : row) : null) as T | null;
  }
  async raw<T = unknown[]>() {
    const s = this.stmt();
    s.setReturnArrays?.(true);
    if (typeof s.setReturnArrays !== "function") {
      const { results } = await this.all<Record<string, unknown>>();
      return results.map((r) => Object.values(r)) as T[];
    }
    return s.all(...this.params) as unknown as T[];
  }
}

/** A D1Database-compatible object backed by node:sqlite. */
export function fakeD1(sqlite: DatabaseSync) {
  return {
    prepare: (query: string) => new Statement(sqlite, query),
    async batch(statements: Statement[]) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(s.allSync());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(query: string) { sqlite.exec(query); return { count: 1, duration: 0 }; },
    async dump() { throw new Error("not supported"); },
  } as unknown as D1Database;
}

// Like a Postgres jsonb column: JSON object/array text comes back parsed.
function parseJsonText(row: Record<string, unknown>) {
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "string" && /^[[{]/.test(v)) {
      try { row[k] = JSON.parse(v); } catch { /* plain text */ }
    }
  }
  return row;
}

/** Postgres-test style helper: `$1` placeholders, `{ rows }` results. */
export class TestSql {
  constructor(readonly sqlite: DatabaseSync) {}
  async exec(query: string) { this.sqlite.exec(query); }
  async query<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<{ rows: T[] }> {
    const s = this.sqlite.prepare(query.replace(/\$(\d+)/g, "?$1"));
    // Like the Postgres tests: Dates become timestamps, arrays/objects JSON (text[] / jsonb columns).
    const values = params.map((v) => toSqlite(v instanceof Date ? v.toISOString()
      : v !== null && typeof v === "object" && !(v instanceof Uint8Array) ? JSON.stringify(v) : v));
    const isReader = /^\s*(select|with|pragma|values)\b/i.test(query) || /\breturning\b/i.test(query);
    if (isReader) return { rows: s.all(...values).map((r) => parseJsonText({ ...r })) as T[] };
    s.run(...values);
    return { rows: [] };
  }
}

export function migratedSqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
  return sqlite;
}

/** Fresh in-memory D1 database with all migrations applied (including the platform seed). */
export function createTestDb(): { db: Db; pg: TestSql; d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = migratedSqlite();
  const d1 = fakeD1(sqlite);
  return { db: createDb(d1), pg: new TestSql(sqlite), d1, sqlite };
}
