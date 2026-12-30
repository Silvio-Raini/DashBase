import type { Hono } from "hono";
import type { Deps } from "../deps.js";
import { canMeasureDistance } from "../following-distance/job.js";
import { jsonError } from "../http.js";

export function registerFollowingDistance(app: Hono, deps: Deps): void {
    app.get("/api/assets/:id/following-distance", async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const analysis = await deps.store.followingDistance(owner, asset.id);
        const hasContent = analysis.segments.length > 0 || analysis.vehicles.length > 0;
        // A camera uploaded later can take over the front slot.
        const isCurrent = hasContent && (await canMeasureDistance(deps, asset));
        return c.json(isCurrent ? analysis : { segments: [], vehicles: [] });
    });
}
