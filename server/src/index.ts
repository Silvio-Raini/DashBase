import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.js";
import { ConfigError } from "./config-error.js";
import { loadEnv } from "./env.js";
import { assertVehicleModel } from "./following-distance/detect.js";
import { backfillDistance } from "./following-distance/job.js";
import {
    backfillChannel,
    backfillGps,
    backfillPlates,
    backfillPosters,
    backfillRecordedAt,
    runDueJobs,
} from "./jobs.js";
import { backfillPlayback } from "./playback.js";
import { assertReadablePlateModel } from "./plates/detect.js";
import { assertPlateReaderFiles } from "./plates/read.js";
import { createPostgresStore } from "./store/postgres.js";
import { createFsStorage } from "./storage/fs.js";
import { mountStaticSite } from "./static-site.js";
import { backfillAnalysis } from "./video-analysis/job.js";
import { assertAnalysisModels } from "./video-analysis/models.js";
import { createStoragePathConfig, defaultStoragePath, OBJECT_STORAGE_PATH_KEY } from "./storage-path.js";

async function main(): Promise<void> {
    const env = loadEnv();
    const store = createPostgresStore(env.databaseUrl);
    try {
        await store.findOperator();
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
                "Check the environment variables and the Postgres service, then redeploy.",
                "Umgebungsvariablen und Postgres-Dienst prüfen und neu deployen.",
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
    if (env.staticDir) mountStaticSite(app, env.staticDir, store);

    serve({ fetch: app.fetch, port: env.port, hostname: "0.0.0.0" }, (info) => {
        console.log(`DashBase listening on ${info.address}:${info.port}`);
        if (seededPath) console.log(`object storage path: ${seededPath}`);
        if (env.staticDir) console.log(`static site: ${env.staticDir}`);
    });

    if (env.worker) {
        try {
            assertReadablePlateModel();
        } catch {
            throw new ConfigError(
                [
                    "DashBase cannot start — plate model is missing.",
                    "DashBase kann nicht starten — das Kennzeichenmodell fehlt.",
                    "",
                    "The production build keeps models/plate/yolo26n-plate-640-fp16.<sha256>.onnx under DASHBASE_STATIC_DIR.",
                    "Der Produktions-Build legt models/plate/yolo26n-plate-640-fp16.<sha256>.onnx unter DASHBASE_STATIC_DIR ab.",
                ].join("\n"),
            );
        }
        try {
            assertPlateReaderFiles();
        } catch {
            throw new ConfigError(
                [
                    "DashBase cannot start — plate reading files are missing.",
                    "DashBase kann nicht starten — Dateien der Kennzeichenerkennung fehlen.",
                    "",
                    "The worker needs server/ocr/*.onnx and server/src/plates/regions/data/*.json.",
                    "Der Worker braucht server/ocr/*.onnx und server/src/plates/regions/data/*.json.",
                ].join("\n"),
            );
        }
        try {
            assertVehicleModel();
        } catch {
            throw new ConfigError(
                [
                    "DashBase cannot start — the vehicle model is missing.",
                    "DashBase kann nicht starten — das Fahrzeugmodell fehlt.",
                    "",
                    "The worker needs server/models/*.onnx.",
                    "Der Worker braucht server/models/*.onnx.",
                ].join("\n"),
            );
        }
        try {
            assertAnalysisModels();
        } catch {
            throw new ConfigError(
                [
                    "DashBase cannot start — a video analysis model is missing.",
                    "DashBase kann nicht starten — ein Modell der Videoanalyse fehlt.",
                    "",
                    "The worker needs server/models/analysis/*.onnx.",
                    "Der Worker braucht server/models/analysis/*.onnx.",
                ].join("\n"),
            );
        }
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
        // The distance estimate uses stored plates, so their backfill is queued first.
        void backfillPlates(deps)
            .catch((err: unknown) => {
                console.error("plate backfill failed", err instanceof Error ? err.message : "error");
            })
            .then(() => backfillDistance(deps))
            .catch((err: unknown) => {
                console.error("distance backfill failed", err instanceof Error ? err.message : "error");
            });
        void backfillAnalysis(deps).catch((err: unknown) => {
            console.error("video analysis backfill failed", err instanceof Error ? err.message : "error");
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
