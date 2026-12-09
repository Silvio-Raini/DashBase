import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { backfillGps, backfillPosters, backfillRecordedAt, runDueJobs } from "./jobs.js";
import { createFileMailer } from "./mail.js";
import { createPostgresStore } from "./store/postgres.js";
import { createFsStorage } from "./storage/fs.js";
import { mountStaticSite } from "./static-site.js";
import { createStoragePathConfig, defaultStoragePath, OBJECT_STORAGE_PATH_KEY } from "./storage-path.js";

const env = loadEnv();
const store = createPostgresStore(env.databaseUrl);
const dataRoot = env.dataDir ? path.resolve(env.dataDir) : process.cwd();
const storagePath = createStoragePathConfig({
    load: () => store.getInstanceSetting(OBJECT_STORAGE_PATH_KEY),
    save: (absolutePath) => store.putInstanceSetting(OBJECT_STORAGE_PATH_KEY, absolutePath, new Date().toISOString()),
    defaultPath: () => defaultStoragePath(dataRoot),
});
const deps = {
    env,
    store,
    storage: createFsStorage(() => storagePath.get()),
    storagePath,
    mailer: createFileMailer(env.mailDir),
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
});

if (env.worker) {
    void backfillRecordedAt(deps).catch((err: unknown) => {
        console.error("recorded-at backfill failed", err instanceof Error ? err.message : "error");
    });
    void backfillGps(deps).catch((err: unknown) => {
        console.error("gps backfill failed", err instanceof Error ? err.message : "error");
    });
    void backfillPosters(deps).catch((err: unknown) => {
        console.error("poster backfill failed", err instanceof Error ? err.message : "error");
    });
    setInterval(() => {
        void runDueJobs(deps).catch((err: unknown) => {
            console.error("worker tick failed", err instanceof Error ? err.message : "error");
        });
    }, 2000);
}
