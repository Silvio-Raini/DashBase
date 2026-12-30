// How many files the browser uploads at once. The limit is advice to the
// signed-in owner; the API enforces nothing with it and grants no access.

import type { Env } from "./env.js";
import { isLocalRequest, type NetworkPolicy, type NetworkRequest, parseNetworks } from "./local-network.js";

/** Matches the fallback in src/cloud/upload-queue.ts. */
export const DEFAULT_UPLOAD_LIMIT = 3;
export const DEFAULT_LAN_UPLOAD_LIMIT = 8;
export const MAX_UPLOAD_LIMIT = 32;

export interface UploadLimit {
    limit: number;
    isLocal: boolean;
}

export function createUploadLimit(env: Env): (request: NetworkRequest) => UploadLimit {
    const limit = env.uploadLimit ?? DEFAULT_UPLOAD_LIMIT;
    const lanLimit = env.lanUploadLimit ?? DEFAULT_LAN_UPLOAD_LIMIT;
    const policy: NetworkPolicy = {
        trustProxy: env.trustProxy,
        publicOrigin: env.publicOrigin,
        trustedProxies: env.trustedProxies?.length ? parseNetworks(env.trustedProxies) : null,
    };
    return (request) =>
        isLocalRequest(request, policy) ? { limit: lanLimit, isLocal: true } : { limit, isLocal: false };
}
