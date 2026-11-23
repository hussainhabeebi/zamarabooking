// Column helpers for Cloudflare D1 (SQLite).
//
// The schema files were written for Postgres; these helpers keep the same names
// (pgTable, timestamp, decimal, jsonb, pgEnum …) but build SQLite columns, so the
// application code keeps the same TypeScript types:
//   timestamp → TEXT, ISO-8601 UTC ("2026-01-31T09:15:00.000Z"), read back as Date.
//               ISO strings sort and compare correctly as text.
//   decimal   → NUMERIC, read back as a string with the column's scale ("1250.00").
//   jsonb     → TEXT holding JSON.
//   textArray → TEXT holding a JSON array of strings.
//   boolean   → INTEGER 0/1.
//   date      → TEXT "YYYY-MM-DD".
import { sql } from "drizzle-orm";
import {
  sqliteTable, text as sqliteText, integer as sqliteInteger, customType,
  index, uniqueIndex, primaryKey,
} from "drizzle-orm/sqlite-core";

export { index, uniqueIndex, primaryKey };
export const pgTable = sqliteTable;

/** SQL expression for "now" in the same format as Date#toISOString(). */
export const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/** SQL expression producing a random UUID v4 (used as the default primary key). */
export const UUID = sql`(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))`;

export const text = (name: string) => sqliteText(name);
export const char = (name: string, _opts?: { length?: number }) => sqliteText(name);
export const date = (name: string) => sqliteText(name);
export const integer = (name: string) => sqliteInteger(name);
export const smallint = (name: string) => sqliteInteger(name);
export const boolean = (name: string) => sqliteInteger(name, { mode: "boolean" });
export const jsonb = (name: string) => sqliteText(name, { mode: "json" });
export const textArray = (name: string) => sqliteText(name, { mode: "json" }).$type<string[]>();

export function toIsoTimestamp(value: Date | string | number): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid timestamp: ${String(value)}`);
  return d.toISOString();
}

const timestampType = customType<{ data: Date; driverData: string }>({
  dataType: () => "text",
  toDriver: (value) => toIsoTimestamp(value),
  fromDriver: (value) => new Date(value),
});

export const timestamp = (name: string, _opts?: { withTimezone?: boolean }) => timestampType(name);

const decimalType = customType<{ data: string; driverData: string; config: { scale?: number } }>({
  dataType: () => "numeric",
  toDriver: (value) => String(value),
  fromDriver: (value) => String(value),
});

/** Money / rates. Stored as NUMERIC; returned as a fixed-scale string like Postgres numeric. */
export const decimal = (name: string, opts?: { precision?: number; scale?: number }) => {
  const scale = opts?.scale ?? 2;
  const col = decimalType(name, { scale });
  // customType's fromDriver has no access to config, so wrap the mapper on the built column.
  const build = (col as unknown as { build: (table: unknown) => { mapFromDriverValue: (v: unknown) => unknown } }).build.bind(col);
  (col as unknown as { build: (table: unknown) => unknown }).build = (table: unknown) => {
    const built = build(table);
    built.mapFromDriverValue = (v: unknown) => {
      if (v === null || v === undefined) return v;
      const n = Number(v);
      return Number.isFinite(n) ? n.toFixed(scale) : String(v);
    };
    return built;
  };
  return col;
};

/** Postgres-style enum: a TEXT column limited (in TypeScript) to the listed values. */
export function pgEnum<const T extends readonly [string, ...string[]]>(_name: string, values: T) {
  const fn = (name: string) => sqliteText(name, { enum: values as unknown as [T[number], ...T[number][]] });
  return Object.assign(fn, { enumValues: values });
}
