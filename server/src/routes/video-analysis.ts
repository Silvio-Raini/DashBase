import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Deps } from "../deps.js";
import { jsonError } from "../http.js";
import type { AssetRow } from "../store/types.js";
import { ANALYSIS_VERSION, enqueueAnalysis } from "../video-analysis/job.js";
import type { VideoAnalysis } from "../video-analysis/types.js";
import { checkAnalysis } from "../video-analysis/validate.js";

const ROUTE = "/api/assets/:id/video-analysis";
const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

function isVideo(asset: AssetRow | null): asset is AssetRow {
    return asset != null && asset.contentType.startsWith("video/");
}

export function registerVideoAnalysis(app: Hono, deps: Deps): void {
    // Without frames when the recording has no analysis.
    app.get(ROUTE, async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const stored = await deps.store.videoAnalysis(owner, asset.id);
        c.header("cache-control", "no-store");
        if (stored) {
            c.header("x-analysis-origin", stored.origin);
            return c.json(stored.analysis);
        }
        const empty: VideoAnalysis = {
            videoId: asset.id,
            fps: 0,
            width: asset.width ?? 0,
            height: asset.height ?? 0,
            frames: [],
        };
        return c.json(empty);
    });

    const limit = bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: (c) => jsonError(c, 413, "too_large") });
    app.put(ROUTE, limit, async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!isVideo(asset)) return jsonError(c, 404, "not_found");
        const body: unknown = await c.req.json().catch(() => null);
        const checked = checkAnalysis(body, asset.id);
        if (!checked.isValid) return c.json({ error: "invalid_analysis", path: checked.path }, 400);
        const { analysis } = checked;
        const stored = await deps.store.putVideoAnalysis(
            owner,
            asset.id,
            { analysis, origin: "import", version: ANALYSIS_VERSION },
            deps.now().toISOString(),
        );
        if (!stored) return jsonError(c, 404, "not_found");
        return c.json({ videoId: asset.id, frames: analysis.frames.length });
    });

    // Dropping an import hands the recording back to the automatic analysis.
    app.delete(ROUTE, async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        if (!(await deps.store.deleteVideoAnalysis(owner, asset.id))) return jsonError(c, 404, "not_found");
        const isQueued = await enqueueAnalysis(deps, asset);
        return c.json({ queued: isQueued });
    });
}
