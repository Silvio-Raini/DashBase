import { describe, expect, it } from "vitest";
import { ConfigError } from "./config-error.js";
import { COMPOSE_DEV_COOKIE_SECRET, DEV_COOKIE_SECRET, loadEnv } from "./env.js";

const base = {
    DATABASE_URL: "postgres://dashbase:dashbase@postgres:5432/dashbase",
    DASHBASE_PUBLIC_ORIGIN: "https://dashbase.example.com",
    DASHBASE_COOKIE_SECRET: `${DEV_COOKIE_SECRET}!!`,
    NODE_ENV: "development",
};

describe("loadEnv", () => {
    it("reads no login from the environment", () => {
        const login = { DASHBASE_ADMIN_EMAIL: "ops@example.com", DASHBASE_ADMIN_PASSWORD: "secure-pass" };
        const env = loadEnv({ ...base, ...login, DASHBASE_EMAIL: "ops@example.com", DASHBASE_PASSWORD: "secure-pass" });
        expect(env).toEqual(loadEnv(base));
        expect(JSON.stringify(env)).not.toMatch(/ops@example|secure-pass/);
    });

    it("lists every missing required variable in plain language", () => {
        expect(() => loadEnv({ NODE_ENV: "development" })).toThrow(ConfigError);
        try {
            loadEnv({ NODE_ENV: "development" });
        } catch (err) {
            expect(err).toBeInstanceOf(ConfigError);
            const message = (err as ConfigError).message;
            expect(message).toContain("DASHBASE_COOKIE_SECRET");
            expect(message).toContain("DASHBASE_PUBLIC_ORIGIN");
            expect(message).toContain("DATABASE_URL");
            expect(message).not.toContain("DASHBASE_ADMIN");
            expect(message).toContain("Set these environment variables");
            expect(message).toContain("Diese Umgebungsvariablen");
        }
    });

    it("accepts documented development cookie secrets outside production", () => {
        expect(loadEnv({ ...base, DASHBASE_COOKIE_SECRET: DEV_COOKIE_SECRET }).cookieSecret).toBe(DEV_COOKIE_SECRET);
        expect(loadEnv({ ...base, DASHBASE_COOKIE_SECRET: COMPOSE_DEV_COOKIE_SECRET }).cookieSecret).toBe(
            COMPOSE_DEV_COOKIE_SECRET,
        );
    });

    it("rejects documented development cookie secrets in production", () => {
        for (const secret of [DEV_COOKIE_SECRET, COMPOSE_DEV_COOKIE_SECRET]) {
            expect(() => loadEnv({ ...base, NODE_ENV: "production", DASHBASE_COOKIE_SECRET: secret })).toThrow(
                ConfigError,
            );
            try {
                loadEnv({ ...base, NODE_ENV: "production", DASHBASE_COOKIE_SECRET: secret });
            } catch (err) {
                expect(err).toBeInstanceOf(ConfigError);
                expect((err as ConfigError).message).toContain("DASHBASE_COOKIE_SECRET");
            }
        }
    });

    it("accepts a unique cookie secret in production", () => {
        const env = loadEnv({
            ...base,
            NODE_ENV: "production",
            DASHBASE_COOKIE_SECRET: "production-dashbase-cookie-secret-value",
        });
        expect(env.cookieSecret).toBe("production-dashbase-cookie-secret-value");
        expect(env.publicOrigin).toBe("https://dashbase.example.com");
    });

    it("reads the upload limits and trusted proxies", () => {
        const empty = loadEnv({
            ...base,
            DASHBASE_UPLOAD_LIMIT: "",
            DASHBASE_LAN_UPLOAD_LIMIT: "",
            DASHBASE_TRUSTED_PROXIES: "",
        });
        expect(empty).toEqual(loadEnv(base));
        expect(empty.uploadLimit).toBe(3);
        expect(empty.trustedProxies).toEqual([]);
        const env = loadEnv({
            ...base,
            DASHBASE_UPLOAD_LIMIT: "2",
            DASHBASE_LAN_UPLOAD_LIMIT: "12",
            DASHBASE_TRUSTED_PROXIES: "172.18.0.2, fd00::/8",
        });
        expect(env.uploadLimit).toBe(2);
        expect(env.lanUploadLimit).toBe(12);
        expect(env.trustedProxies).toEqual(["172.18.0.2", "fd00::/8"]);
        for (const value of ["0", "33", "7.5", "many"]) {
            for (const name of ["DASHBASE_UPLOAD_LIMIT", "DASHBASE_LAN_UPLOAD_LIMIT"]) {
                expect(() => loadEnv({ ...base, [name]: value }), `${name}=${value}`).toThrow(ConfigError);
            }
        }
        expect(() => loadEnv({ ...base, DASHBASE_TRUSTED_PROXIES: "proxy.local" })).toThrow(ConfigError);
    });
});
