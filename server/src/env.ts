import { missingEnvError } from "./config-error.js";
import { parseNetworks } from "./local-network.js";
import { DEFAULT_LAN_UPLOAD_LIMIT, DEFAULT_UPLOAD_LIMIT, MAX_UPLOAD_LIMIT } from "./upload-limit.js";

export interface Env {
    databaseUrl: string;
    publicOrigin: string;
    cookieSecret: string;
    cookieSecure: boolean;
    sessionTtlSec: number;
    maxUploadBytes: number;
    trustProxy: boolean;
    /** Concurrent uploads outside the local network. */
    uploadLimit?: number;
    /** Concurrent uploads for a direct connection in the local network. */
    lanUploadLimit?: number;
    /** Proxy addresses or CIDR ranges for local network detection; empty accepts any local peer. */
    trustedProxies?: string[];
    /** Optional S3-compatible backend; empty when using on-disk object storage. */
    s3Endpoint: string;
    s3Region: string;
    s3Bucket: string;
    s3AccessKey: string;
    s3SecretKey: string;
    port: number;
    worker: boolean;
    /** Absolute path to Vite dist/; unset keeps API-only (local `npm run dev:api`). */
    staticDir: string | null;
    /** Preferred data root for default object storage (`<dir>/dashbase-objects`). */
    dataDir: string | null;
}

const DEV_SECRET = "dev-only-change-me-dashbase-cookie-secret";
/** Documented compose development cookie secret; production refuses it. */
const COMPOSE_DEV_SECRET = "dev-only-change-me-dashbase-cookie-secret-32";

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const nodeEnv = source.NODE_ENV ?? "development";
    const missing: string[] = [];
    const hints: string[] = [
        "Required: DATABASE_URL, DASHBASE_PUBLIC_ORIGIN (or APP_URL), DASHBASE_COOKIE_SECRET.",
        "DASHBASE_PUBLIC_ORIGIN must match the browser URL exactly (https://…, no trailing slash).",
    ];

    const cookieSecret = optional(source, "DASHBASE_COOKIE_SECRET");
    if (!cookieSecret) missing.push("DASHBASE_COOKIE_SECRET (≥ 32 characters)");
    else if (cookieSecret.length < 32) {
        throw missingEnvError(["DASHBASE_COOKIE_SECRET is shorter than 32 characters"], hints);
    }
    if (nodeEnv === "production" && (cookieSecret === DEV_SECRET || cookieSecret === COMPOSE_DEV_SECRET)) {
        throw missingEnvError(
            ["DASHBASE_COOKIE_SECRET must not be a documented development value in production"],
            hints,
        );
    }

    const publicOrigin = (
        source.DASHBASE_PUBLIC_ORIGIN?.trim() ||
        source.APP_URL?.trim() ||
        source.PUBLIC_URL?.trim() ||
        ""
    ).replace(/\/$/, "");
    if (!publicOrigin) {
        missing.push("DASHBASE_PUBLIC_ORIGIN (or APP_URL / PUBLIC_URL) — public HTTPS URL of this app");
    }

    const databaseUrl = optional(source, "DATABASE_URL");
    if (!databaseUrl) missing.push("DATABASE_URL — Postgres connection string");

    const s3Endpoint = source.S3_ENDPOINT?.trim() || "";
    const s3AccessKey = source.S3_ACCESS_KEY?.trim() || "";
    const s3SecretKey = source.S3_SECRET_KEY?.trim() || "";
    if (s3Endpoint || s3AccessKey || s3SecretKey) {
        if (!s3Endpoint) missing.push("S3_ENDPOINT (required when any S3_* variable is set)");
        if (!s3AccessKey) missing.push("S3_ACCESS_KEY (required when any S3_* variable is set)");
        if (!s3SecretKey) missing.push("S3_SECRET_KEY (required when any S3_* variable is set)");
    }

    if (missing.length > 0) throw missingEnvError(missing, hints);

    return {
        databaseUrl: databaseUrl!,
        publicOrigin,
        cookieSecret: cookieSecret!,
        cookieSecure: source.DASHBASE_COOKIE_SECURE === "1" || source.DASHBASE_COOKIE_SECURE === "true",
        sessionTtlSec: numberEnv(source.DASHBASE_SESSION_TTL_SEC, 60 * 60 * 24 * 14),
        maxUploadBytes: numberEnv(source.DASHBASE_MAX_UPLOAD_BYTES, 20 * 1024 * 1024 * 1024),
        trustProxy: source.DASHBASE_TRUST_PROXY === "1" || source.DASHBASE_TRUST_PROXY === "true",
        uploadLimit: uploadLimitEnv(source, "DASHBASE_UPLOAD_LIMIT", DEFAULT_UPLOAD_LIMIT),
        lanUploadLimit: uploadLimitEnv(source, "DASHBASE_LAN_UPLOAD_LIMIT", DEFAULT_LAN_UPLOAD_LIMIT),
        trustedProxies: trustedProxiesEnv(optional(source, "DASHBASE_TRUSTED_PROXIES")),
        s3Endpoint,
        s3Region: source.S3_REGION || "us-east-1",
        s3Bucket: source.S3_BUCKET || "dashbase",
        s3AccessKey,
        s3SecretKey,
        port: numberEnv(source.PORT, 8787),
        worker: source.DASHBASE_WORKER !== "0",
        staticDir: source.DASHBASE_STATIC_DIR?.trim() || null,
        dataDir: source.DASHBASE_DATA_DIR?.trim() || null,
    };
}

function optional(source: NodeJS.ProcessEnv, name: string): string {
    return source[name]?.trim() || "";
}

function numberEnv(value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw missingEnvError(
            [`invalid numeric environment value`],
            ["Check PORT, DASHBASE_SESSION_TTL_SEC, DASHBASE_MAX_UPLOAD_BYTES."],
        );
    }
    return parsed;
}

function uploadLimitEnv(source: NodeJS.ProcessEnv, name: string, fallback: number): number {
    const value = optional(source, name);
    if (!value) return fallback;
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || parsed < 1 || parsed > MAX_UPLOAD_LIMIT) {
        throw missingEnvError([name], [`Use a whole number from 1 to ${MAX_UPLOAD_LIMIT}, or leave it empty.`]);
    }
    return parsed;
}

function trustedProxiesEnv(value: string): string[] {
    const entries = value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
    if (!parseNetworks(entries)) {
        throw missingEnvError(
            ["DASHBASE_TRUSTED_PROXIES"],
            ["Use comma-separated IP addresses or CIDR ranges, e.g. 172.18.0.2,10.0.0.0/24."],
        );
    }
    return entries;
}

export const DEV_COOKIE_SECRET = DEV_SECRET;
export const COMPOSE_DEV_COOKIE_SECRET = COMPOSE_DEV_SECRET;
