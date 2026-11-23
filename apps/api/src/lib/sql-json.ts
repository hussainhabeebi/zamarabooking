// JSON helpers for D1 (SQLite JSON1). Columns declared `jsonb` in the schema are TEXT
// holding JSON; these build the SQLite equivalents of the Postgres jsonb operators.
import { sql, type SQL, type AnyColumn } from "drizzle-orm";

/** JSON path with quoted labels: jsonPath("akbarCancellation", "123") → $."akbarCancellation"."123" */
export function jsonPath(...keys: string[]): string {
  return "$" + keys.map((k) => {
    if (k.includes('"')) throw new Error(`JSON key may not contain a double quote: ${k}`);
    return `."${k}"`;
  }).join("");
}

/** Shallow merge like Postgres `coalesce(col, '{}') || obj`: each top-level key of obj replaces the old one. */
export function jsonMerge(target: SQL | AnyColumn, obj: Record<string, unknown>): SQL {
  const base = sql`coalesce(${target}, '{}')`;
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  if (!entries.length) return base;
  return sql`json_set(${base}, ${sql.join(entries.map(([k, v]) => sql`${jsonPath(k)}, json(${JSON.stringify(v)})`), sql`, `)})`;
}

/** Sets the value at a nested path (creating missing objects), like jsonb_set(col, '{a,b}', value). */
export function jsonSetPath(target: SQL | AnyColumn, keys: string[], value: unknown): SQL {
  return sql`json_set(coalesce(${target}, '{}'), ${jsonPath(...keys)}, json(${JSON.stringify(value)}))`;
}

/** The value at a nested path as an SQL value (NULL when missing), like col #>> '{a,b}'. */
export function jsonGet(target: SQL | AnyColumn, ...keys: string[]): SQL {
  return sql`json_extract(${target}, ${jsonPath(...keys)})`;
}
