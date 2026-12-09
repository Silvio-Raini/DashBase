import { serve } from "@hono/node-server";
import path from "node:path";
import { ensureAdminUser } from "./admin-user.js";
import { createApp } from "./app.js";
import { ConfigError } from "./config-error.js";
import { loadEnv } from "./env.js";
import { backfillChannel, backfillGps, backfillPosters, backfillRecordedAt, runDueJobs } from "./jobs.js";
import { backfillPlayback } from "./playback.js";
import { createPostgresStore } from "./store/postgres.js";
import { createFsStorage } from "./storage/fs.js";
import { mountStaticSite } from "./static-site.js";
import { createStoragePathConfig, defaultStoragePath, OBJECT_STORAGE_PATH_KEY } from "./storage-path.js";

async function main(): Promise<void> {
    const env = loadEnv();
    const store = createPostgresStore(env.databaseUrl);
    try {
        await ensureAdminUser(store, env);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new ConfigError(
            [
                "DashBase cannot start — database connection failed.",
                "DashBase kann nicht starten — Datenbankverbindung fehlgeschlagen.",
                "",
                `DATABASE_URL: ${env.databaseUrl.replace(/:[^:@/]+@/, ":***@")}`,
                `Detail: ${detail}`,
                "",
                "Fix in Coolify → Environment Variables / the Postgres service, then redeploy.",
                "In Coolify unter „Environment Variables“ bzw. dem Postgres-Dienst prüfen und neu deployen.",
                "Typical causes: wrong host (use service name `postgres` in compose), wrong password, DB not ready.",
            ].join("\n"),
        );
    }

    const dataRoot = env.dataDir ? path.resolve(env.dataDir) : process.cwd();
    const storagePath = createStoragePathConfig({
        load: () => store.getInstanceSetting(OBJECT_STORAGE_PATH_KEY),
        save: (absolutePath) =>
            store.putInstanceSetting(OBJECT_STORAGE_PATH_KEY, absolutePath, new Date().toISOString()),
        defaultPath: () => defaultStoragePath(dataRoot),
    });
    const deps = {
        env,
        store,
        storage: createFsStorage(() => storagePath.get()),
        storagePath,
        now: () => new Date(),
    };

    const seededPath = await storagePath.ensureSeeded();
    await deps.storage.ensureBucket();
    const app = createApp(deps);
    if (env.staticDir) mountStaticSite(app, env.staticDir);

    serve({ fetch: app.fetch, port: env.port, hostname: "0.0.0.0" }, (info) => {
        console.log(`DashBase listening on ${info.address}:${info.port}`);
        if (seededPath) console.log(`object storage path: ${seededPath}`);
        if (env.staticDir) console.log(`static site: ${env.staticDir}`);
        console.log(`operator login: ${env.adminEmail}`);
    });

    if (env.worker) {
        void backfillRecordedAt(deps).catch((err: unknown) => {
            console.error("recorded-at backfill failed", err instanceof Error ? err.message : "error");
        });
        void backfillChannel(deps).catch((err: unknown) => {
            console.error("channel backfill failed", err instanceof Error ? err.message : "error");
        });
        void backfillGps(deps).catch((err: unknown) => {
            console.error("gps backfill failed", err instanceof Error ? err.message : "error");
        });
        void backfillPosters(deps).catch((err: unknown) => {
            console.error("poster backfill failed", err instanceof Error ? err.message : "error");
        });
        void backfillPlayback(deps).catch((err: unknown) => {
            console.error("playback backfill failed", err instanceof Error ? err.message : "error");
        });
        // One tick at a time: overlapping ticks would stack ffmpeg encodes on the host.
        let working = false;
        setInterval(() => {
            if (working) return;
            working = true;
            void runDueJobs(deps)
                .catch((err: unknown) => {
                    console.error("worker tick failed", err instanceof Error ? err.message : "error");
                })
                .finally(() => {
                    working = false;
                });
        }, 2000);
    }
}

main().catch((err: unknown) => {
    if (err instanceof ConfigError) {
        console.error(`\n${err.message}\n`);
        process.exit(1);
    }
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(1);
});
