export interface Env {
    databaseUrl: string;
    publicOrigin: string;
    cookieSecret: string;
    cookieSecure: boolean;
    sessionTtlSec: number;
    exposeDevTokens: boolean;
    maxUploadBytes: number;
    trustProxy: boolean;
    /** Optional S3-compatible backend; empty when using on-disk object storage. */
    s3Endpoint: string;
    s3Region: string;
    s3Bucket: string;
    s3AccessKey: string;
    s3SecretKey: string;
    port: number;
    worker: boolean;
    mailDir: string | null;
    /** Absolute path to Vite dist/; unset keeps API-only (local `npm run dev:api`). */
    staticDir: string | null;
    /** Preferred data root for default object storage (`<dir>/dashbase-objects`). */
    dataDir: string | null;
}

const DEV_SECRET = "dev-only-change-me-dashbase-cookie-secret";

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const nodeEnv = source.NODE_ENV ?? "development";
    const cookieSecret = required(source, "DASHBASE_COOKIE_SECRET");
    if (cookieSecret.length < 32) throw new Error("DASHBASE_COOKIE_SECRET must be at least 32 characters");
    if (nodeEnv === "production" && cookieSecret === DEV_SECRET) {
        throw new Error("refusing the development cookie secret in production");
    }
    const publicOrigin = (
        source.DASHBASE_PUBLIC_ORIGIN?.trim() ||
        source.APP_URL?.trim() ||
        source.PUBLIC_URL?.trim() ||
        ""
    ).replace(/\/$/, "");
    if (!publicOrigin) {
        throw new Error("DASHBASE_PUBLIC_ORIGIN (or APP_URL / PUBLIC_URL) is required");
    }
    const s3Endpoint = source.S3_ENDPOINT?.trim() || "";
    const s3AccessKey = source.S3_ACCESS_KEY?.trim() || "";
    const s3SecretKey = source.S3_SECRET_KEY?.trim() || "";
    if (s3Endpoint || s3AccessKey || s3SecretKey) {
        if (!s3Endpoint) throw new Error("S3_ENDPOINT is required when any S3_* variable is set");
        if (!s3AccessKey) throw new Error("S3_ACCESS_KEY is required when any S3_* variable is set");
        if (!s3SecretKey) throw new Error("S3_SECRET_KEY is required when any S3_* variable is set");
    }
    return {
        databaseUrl: required(source, "DATABASE_URL"),
        publicOrigin,
        cookieSecret,
        cookieSecure: source.DASHBASE_COOKIE_SECURE === "1" || source.DASHBASE_COOKIE_SECURE === "true",
        sessionTtlSec: numberEnv(source.DASHBASE_SESSION_TTL_SEC, 60 * 60 * 24 * 14),
        exposeDevTokens: source.DASHBASE_DEV_EXPOSE_TOKENS === "1",
        maxUploadBytes: numberEnv(source.DASHBASE_MAX_UPLOAD_BYTES, 20 * 1024 * 1024 * 1024),
        trustProxy: source.DASHBASE_TRUST_PROXY === "1" || source.DASHBASE_TRUST_PROXY === "true",
        s3Endpoint,
        s3Region: source.S3_REGION || "us-east-1",
        s3Bucket: source.S3_BUCKET || "dashbase",
        s3AccessKey,
        s3SecretKey,
        port: numberEnv(source.PORT, 8787),
        worker: source.DASHBASE_WORKER !== "0",
        mailDir: source.DASHBASE_MAIL_DIR || null,
        staticDir: source.DASHBASE_STATIC_DIR?.trim() || null,
        dataDir: source.DASHBASE_DATA_DIR?.trim() || null,
    };
}

function required(source: NodeJS.ProcessEnv, name: string): string {
    const value = source[name]?.trim();
    if (!value) throw new Error(`${name} is required`);
    return value;
}

function numberEnv(value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("invalid numeric environment value");
    return parsed;
}

export const DEV_COOKIE_SECRET = DEV_SECRET;
