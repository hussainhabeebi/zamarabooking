import { drizzle } from "drizzle-orm/d1";
import type { SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import * as schema from "./schema/index.js";

// Cloudflare D1 (SQLite) client. `d1` is the D1 binding from the Worker env (env.DB).
export function createDb(d1: D1Database) {
  return drizzle(withParamLimit(d1), { schema });
}

export type Db = ReturnType<typeof createDb>;
export { schema };

const dialect = new SQLiteAsyncDialect();

/**
 * Runs raw SQL statements as one D1 batch. D1 executes a batch as a single
 * transaction: statements run in order and all roll back if one fails.
 * Returns each statement's rows (use RETURNING on writes to get rows back).
 */
export async function batchAll(db: Pick<Db, "$client">, queries: SQL[]): Promise<Record<string, unknown>[][]> {
  const statements = queries.map((q) => {
    const built = dialect.sqlToQuery(q);
    return db.$client.prepare(built.sql).bind(...built.params);
  });
  const results = await db.$client.batch<Record<string, unknown>>(statements);
  return results.map((r) => r.results ?? []);
}

// D1 rejects statements with more than 100 bound parameters. Drizzle binds one
// parameter per value, so a multi-row insert or a long IN (...) list can go over.
// For those statements only, the values are written into the SQL as literals.
const D1_MAX_PARAMS = 100;

type Bindable = string | number | boolean | null | undefined | ArrayBuffer | ArrayBufferView;

function sqlLiteral(v: Bindable): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new RangeError(`Cannot bind non-finite number ${v}`);
    return String(v);
  }
  if (typeof v === "bigint") return String(v);
  if (typeof v === "string") return `'${v.replace(/'/g, "''")}'`;
  const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return `X'${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}'`;
}

/** Replaces each `?` placeholder outside quotes/comments with the matching literal. */
export function inlineParams(query: string, params: readonly Bindable[]): string {
  let out = "";
  let p = 0;
  for (let i = 0; i < query.length; i++) {
    const ch = query[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const end = query.indexOf(ch, i + 1);
      const stop = end === -1 ? query.length : end;
      out += query.slice(i, stop + 1);
      i = stop;
    } else if (ch === "-" && query[i + 1] === "-") {
      const end = query.indexOf("\n", i);
      const stop = end === -1 ? query.length - 1 : end;
      out += query.slice(i, stop + 1);
      i = stop;
    } else if (ch === "?") {
      // ?NNN numbered placeholders are not produced by drizzle; treat bare ? only.
      if (p >= params.length) throw new Error("More placeholders than parameters");
      out += sqlLiteral(params[p++]);
    } else {
      out += ch;
    }
  }
  if (p !== params.length) throw new Error("More parameters than placeholders");
  return out;
}

function withParamLimit(d1: D1Database): D1Database {
  const wrapStatement = (query: string, stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") {
          return (...values: unknown[]) => {
            if (values.length <= D1_MAX_PARAMS) return target.bind(...values);
            return d1.prepare(inlineParams(query, values as Bindable[]));
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  return new Proxy(d1, {
    get(target, prop, receiver) {
      if (prop === "prepare") return (query: string) => wrapStatement(query, target.prepare(query));
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
