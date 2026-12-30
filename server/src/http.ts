import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import type { Deps } from "./deps.js";
import type { Env } from "./env.js";

export function jsonError(c: Context, status: number, error: string) {
    return c.json({ error }, status as 400);
}

export async function readBody(c: Context): Promise<Record<string, unknown>> {
    const body: unknown = await c.req.json().catch(() => null);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export function stringField(body: Record<string, unknown>, key: string): string {
    return rawStringField(body, key).trim();
}

/** For passwords, where surrounding spaces are part of the value. */
export function rawStringField(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value : "";
}

export function readCookie(header: string | undefined, name: string): string | null {
    if (!header) return null;
    for (const part of header.split(";")) {
        const trimmed = part.trim();
        const eq = trimmed.indexOf("=");
        if (eq === -1) continue;
        if (trimmed.slice(0, eq) !== name) continue;
        return decodeURIComponent(trimmed.slice(eq + 1));
    }
    return null;
}

export function sessionCookie(token: string, env: Env, maxAge = env.sessionTtlSec): string {
    const parts = [
        `dashbase_session=${encodeURIComponent(token)}`,
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
        `Max-Age=${maxAge}`,
    ];
    if (env.cookieSecure) parts.push("Secure");
    return parts.join("; ");
}

export function shareCookie(value: string, env: Env): string {
    const parts = [
        `dashbase_share=${encodeURIComponent(value)}`,
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
        "Max-Age=14400",
    ];
    if (env.cookieSecure) parts.push("Secure");
    return parts.join("; ");
}

export function sameOrigin(c: Context, env: Env): boolean {
    const method = c.req.method;
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
    const origin = c.req.header("origin")?.trim().replace(/\/$/, "") ?? "";
    if (!origin) return false;
    return origin === env.publicOrigin;
}

export function clientIp(c: Context, env: Env): string {
    if (env.trustProxy) {
        const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
        if (forwarded) return forwarded;
    }
    return "local";
}

/** Address of the socket peer, or undefined for a request without a connection. */
export function peerAddress(c: Context): string | undefined {
    return c.env?.incoming?.socket ? getConnInfo(c).remote.address : undefined;
}

const buckets = new Map<string, { tokens: number; updated: number }>();

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    const row = buckets.get(key);
    if (!row || now - row.updated >= windowMs) {
        buckets.set(key, { tokens: limit - 1, updated: now });
        return true;
    }
    if (row.tokens <= 0) return false;
    row.tokens -= 1;
    return true;
}

/** Limits credential checks to 10 per minute, action and address. */
export function allowAttempt(c: Context, deps: Deps, action: string): boolean {
    return rateLimit(`${action}:${clientIp(c, deps.env)}`, 10, 60_000, deps.now().getTime());
}

export function resetRateLimits(): void {
    buckets.clear();
}

export function isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function parseRange(
    header: string | undefined,
    size: number,
): { start: number; end: number } | null | "unsatisfiable" {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match) return "unsatisfiable";
    const startRaw = match[1] ?? "";
    const endRaw = match[2] ?? "";
    if (!startRaw && !endRaw) return "unsatisfiable";
    if (!startRaw) {
        const suffix = Number(endRaw);
        if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
        const start = Math.max(0, size - suffix);
        return { start, end: size - 1 };
    }
    const start = Number(startRaw);
    const end = endRaw ? Number(endRaw) : size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end)) return "unsatisfiable";
    if (start < 0 || start >= size || end < start) return "unsatisfiable";
    return { start, end: Math.min(end, size - 1) };
}
