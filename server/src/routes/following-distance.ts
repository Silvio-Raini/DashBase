import type { Hono } from "hono";
import type { Deps } from "../deps.js";
import { distanceFacing } from "../following-distance/job.js";
import { jsonError } from "../http.js";

export function registerFollowingDistance(app: Hono, deps: Deps): void {
    app.get("/api/assets/:id/following-distance", async (c) => {
        const owner = c.get("userId");
        const asset = await deps.store.getAsset(owner, c.req.param("id"));
        if (!asset) return jsonError(c, 404, "not_found");
        const analysis = await deps.store.followingDistance(owner, asset.id);
        const facing = await distanceFacing(deps, asset);
        const storedFacing = analysis.facing ?? "front";
        const hasContent = analysis.segments.length > 0 || analysis.vehicles.length > 0;
        // A camera uploaded later can take over the front slot. A stored facing
        // that no longer matches the filename is withheld until it is measured again.
        const isCurrent = hasContent && facing !== null && storedFacing === facing;
        return c.json(isCurrent ? { ...analysis, facing } : { segments: [], vehicles: [] });
    });
}
