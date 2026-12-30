import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { createMemoryStore } from "./store/memory.js";
import { createFsStorage } from "./storage/fs.js";
import { createStoragePathConfig } from "./storage-path.js";
import { DEFAULT_LAN_UPLOAD_LIMIT } from "./upload-limit.js";

const ORIGIN = "https://dashbase.example.com";
const REMOTE = { limit: 3, isLocal: false };
const closers: (() => void)[] = [];

afterEach(() => {
    for (const close of closers.splice(0)) close();
});

function createTestApp(vars: Record<string, string>) {
    const env = loadEnv({
        DATABASE_URL: "postgres://unused",
        DASHBASE_PUBLIC_ORIGIN: ORIGIN,
        DASHBASE_COOKIE_SECRET: "test-only-cookie-secret-of-enough-length",
        DASHBASE_TRUST_PROXY: "1",
        ...vars,
    });
    const storagePath = createStoragePathConfig({
        load: async () => null,
        save: async () => {},
        validate: async () => {},
        seedDefault: false,
        defaultPath: () => "/unused",
    });
    return createApp({
        env,
        store: createMemoryStore(),
        storage: createFsStorage(() => storagePath.get()),
        storagePath,
        now: () => new Date("2026-06-01T12:00:00.000Z"),
    });
}

async function signIn(app: ReturnType<typeof createApp>): Promise<string> {
    const setup = await app.request("/api/setup", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", username: "operator", password: "long-password" }),
    });
    expect(setup.status).toBe(200);
    return (setup.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

/** Serves the app on a real socket, so requests carry a peer address. */
async function start(vars: Record<string, string> = {}) {
    const app = createTestApp(vars);
    const cookie = await signIn(app);
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    closers.push(() => {
        if ("closeAllConnections" in server) server.closeAllConnections();
        server.close();
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/upload-limit`;
    return {
        url,
        ask: async (headers: Record<string, string> = {}) => {
            const response = await fetch(url, { headers: { cookie, ...headers } });
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe("no-store");
            return response.json();
        },
    };
}

describe("GET /api/upload-limit", () => {
    it("raises the limit for a local client behind the proxy", async () => {
        const { ask } = await start();
        expect(DEFAULT_LAN_UPLOAD_LIMIT).toBeGreaterThan(3);
        expect(await ask({ "x-forwarded-for": "192.168.1.20" })).toEqual({
            limit: DEFAULT_LAN_UPLOAD_LIMIT,
            isLocal: true,
        });
    });

    it("keeps three for tunnel traffic, public clients and unclear requests", async () => {
        const { ask } = await start();
        expect(await ask({ "x-forwarded-for": "172.18.0.9", "cf-ray": "8f00aa-FRA" })).toEqual(REMOTE);
        expect(await ask({ "x-forwarded-for": "172.18.0.9", "cf-connecting-ip": "203.0.113.9" })).toEqual(REMOTE);
        expect(await ask({ "x-forwarded-for": "203.0.113.9" })).toEqual(REMOTE);
        expect(await ask()).toEqual(REMOTE);
    });

    it("applies the configured limits and trusted proxies", async () => {
        const trusted = await start({ DASHBASE_LAN_UPLOAD_LIMIT: "12", DASHBASE_TRUSTED_PROXIES: "127.0.0.0/8" });
        expect(await trusted.ask({ "x-forwarded-for": "10.0.0.7" })).toEqual({ limit: 12, isLocal: true });
        expect(await trusted.ask({ "x-forwarded-for": "203.0.113.9" })).toEqual(REMOTE);
        const custom = await start({ DASHBASE_UPLOAD_LIMIT: "2" });
        expect(await custom.ask({ "x-forwarded-for": "203.0.113.9" })).toEqual({ limit: 2, isLocal: false });
        expect(await custom.ask({ "cf-ray": "8f00aa-FRA" })).toEqual({ limit: 2, isLocal: false });
        expect(await custom.ask({ "x-forwarded-for": "10.0.0.7" })).toEqual({
            limit: DEFAULT_LAN_UPLOAD_LIMIT,
            isLocal: true,
        });
        const other = await start({ DASHBASE_TRUSTED_PROXIES: "10.9.9.9" });
        expect(await other.ask({ "x-forwarded-for": "10.0.0.7" })).toEqual(REMOTE);
    });

    it("answers only the signed-in owner", async () => {
        const { url } = await start();
        const response = await fetch(url, { headers: { "x-forwarded-for": "192.168.1.20" } });
        expect(response.status).toBe(401);
    });

    it("falls back to three without a socket", async () => {
        const app = createTestApp({});
        const cookie = await signIn(app);
        const response = await app.request("/api/upload-limit", {
            headers: { cookie, "x-forwarded-for": "192.168.1.20" },
        });
        expect(await response.json()).toEqual(REMOTE);
    });
});
