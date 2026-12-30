import type { Hono } from "hono";
import type { Deps } from "../deps.js";
import { canMeasureDistance } from "../following-distance/job.js";
import { jsonError } from "../http.js";

export function registerFollowingDistance(app: Hono, deps: Deps): void {
    app.get("/api/assets/:id/following-distance", async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const segments = await deps.store.followingDistance(owner, asset.id);
        // A camera uploaded later can take over the front slot.
        const isCurrent = segments.length > 0 && (await canMeasureDistance(deps, asset));
        return c.json({ segments: isCurrent ? segments : [] });
    });
}
