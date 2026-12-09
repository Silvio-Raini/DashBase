import { describe, expect, it } from "vitest";
import { ConfigError } from "./config-error.js";
import { DEV_COOKIE_SECRET, loadEnv } from "./env.js";

const base = {
    DATABASE_URL: "postgres://dashbase:dashbase@postgres:5432/dashbase",
    DASHBASE_PUBLIC_ORIGIN: "https://dashbase.example.com",
    DASHBASE_COOKIE_SECRET: `${DEV_COOKIE_SECRET}!!`,
    DASHBASE_ADMIN_EMAIL: "ops@example.com",
    DASHBASE_ADMIN_PASSWORD: "secure-pass",
    NODE_ENV: "development",
};

describe("loadEnv", () => {
    it("loads admin login from DASHBASE_ADMIN_*", () => {
        const env = loadEnv(base);
        expect(env.adminEmail).toBe("ops@example.com");
        expect(env.adminPassword).toBe("secure-pass");
        expect(env.publicOrigin).toBe("https://dashbase.example.com");
    });

    it("accepts DASHBASE_EMAIL / DASHBASE_PASSWORD aliases", () => {
        const env = loadEnv({
            ...base,
            DASHBASE_ADMIN_EMAIL: undefined,
            DASHBASE_ADMIN_PASSWORD: undefined,
            DASHBASE_EMAIL: "alias@example.com",
            DASHBASE_PASSWORD: "alias-pass",
        });
        expect(env.adminEmail).toBe("alias@example.com");
        expect(env.adminPassword).toBe("alias-pass");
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
            expect(message).toContain("DASHBASE_ADMIN_EMAIL");
            expect(message).toContain("DASHBASE_ADMIN_PASSWORD");
            expect(message).toContain("Coolify");
            expect(message).toContain("Environment Variables");
        }
    });

    it("rejects a too-short admin password with a clear message", () => {
        expect(() =>
            loadEnv({
                ...base,
                DASHBASE_ADMIN_PASSWORD: "short",
            }),
        ).toThrow(/DASHBASE_ADMIN_PASSWORD must be at least 8 characters/);
    });
});
