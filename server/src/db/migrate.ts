import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1 });
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../migrations");

await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
    id text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
)`;

const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
for (const file of files) {
    const applied = await sql`SELECT id FROM schema_migrations WHERE id = ${file}`;
    if (applied.length > 0) continue;
    const body = await readFile(join(dir, file), "utf8");
    await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (id) VALUES (${file})`;
    });
    console.log(`applied ${file}`);
}

await sql.end();
