import { missingEnvError } from "./config-error.js";

export interface Env {
    databaseUrl: string;
    publicOrigin: string;
    cookieSecret: string;
    cookieSecure: boolean;
    sessionTtlSec: number;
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
    /** Absolute path to Vite dist/; unset keeps API-only (local `npm run dev:api`). */
    staticDir: string | null;
    /** Preferred data root for default object storage (`<dir>/dashbase-objects`). */
    dataDir: string | null;
    /** Single operator login — no self-service accounts. */
    adminEmail: string;
    adminPassword: string;
    adminDisplayName: string;
}

const DEV_SECRET = "dev-only-change-me-dashbase-cookie-secret";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const nodeEnv = source.NODE_ENV ?? "development";
    const missing: string[] = [];
    const hints: string[] = [
        "Required login vars: DASHBASE_ADMIN_EMAIL + DASHBASE_ADMIN_PASSWORD",
        "  (aliases: DASHBASE_EMAIL / DASHBASE_PASSWORD).",
        "Also required: DATABASE_URL, DASHBASE_PUBLIC_ORIGIN (or APP_URL), DASHBASE_COOKIE_SECRET.",
        "DASHBASE_PUBLIC_ORIGIN must match the browser URL exactly (https://…, no trailing slash).",
    ];

    const cookieSecret = optional(source, "DASHBASE_COOKIE_SECRET");
    if (!cookieSecret) missing.push("DASHBASE_COOKIE_SECRET (≥ 32 characters)");
    else if (cookieSecret.length < 32) {
        throw missingEnvError(["DASHBASE_COOKIE_SECRET is shorter than 32 characters"], hints);
    }
    if (nodeEnv === "production" && cookieSecret === DEV_SECRET) {
        throw missingEnvError(
            ["DASHBASE_COOKIE_SECRET must not be the documented development value in production"],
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

    const adminEmail = (
        source.DASHBASE_ADMIN_EMAIL?.trim() ||
        source.DASHBASE_EMAIL?.trim() ||
        ""
    ).toLowerCase();
    if (!adminEmail) missing.push("DASHBASE_ADMIN_EMAIL (or DASHBASE_EMAIL) — login email");
    else if (!EMAIL.test(adminEmail) || adminEmail.length > 320) {
        throw missingEnvError(["DASHBASE_ADMIN_EMAIL is not a valid email address"], hints);
    }

    const adminPassword = source.DASHBASE_ADMIN_PASSWORD?.trim() || source.DASHBASE_PASSWORD?.trim() || "";
    if (!adminPassword) missing.push("DASHBASE_ADMIN_PASSWORD (or DASHBASE_PASSWORD) — login password");
    else if (adminPassword.length < 8) {
        throw missingEnvError(["DASHBASE_ADMIN_PASSWORD must be at least 8 characters"], hints);
    }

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
        s3Endpoint,
        s3Region: source.S3_REGION || "us-east-1",
        s3Bucket: source.S3_BUCKET || "dashbase",
        s3AccessKey,
        s3SecretKey,
        port: numberEnv(source.PORT, 8787),
        worker: source.DASHBASE_WORKER !== "0",
        staticDir: source.DASHBASE_STATIC_DIR?.trim() || null,
        dataDir: source.DASHBASE_DATA_DIR?.trim() || null,
        adminEmail,
        adminPassword,
        adminDisplayName: (source.DASHBASE_ADMIN_NAME?.trim() || "Admin").slice(0, 80),
    };
}

function optional(source: NodeJS.ProcessEnv, name: string): string {
    return source[name]?.trim() || "";
}

function numberEnv(value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw missingEnvError([`invalid numeric environment value`], [
            "Check PORT, DASHBASE_SESSION_TTL_SEC, DASHBASE_MAX_UPLOAD_BYTES.",
        ]);
    }
    return parsed;
}

export const DEV_COOKIE_SECRET = DEV_SECRET;
