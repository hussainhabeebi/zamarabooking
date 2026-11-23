import { defineConfig } from "drizzle-kit";

// Cloudflare D1 (SQLite). `drizzle-kit generate` writes SQL migrations to drizzle/d1;
// apply them with `wrangler d1 migrations apply zamra-db --remote` from apps/api.
export default defineConfig({
  schema: "./src/schema/index.ts",
  out: "./drizzle/d1",
  dialect: "sqlite",
  verbose: true,
  strict: true,
});
