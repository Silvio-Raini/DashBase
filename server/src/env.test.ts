import { describe, expect, it } from "vitest";
import { ConfigError } from "./config-error.js";
import { DEV_COOKIE_SECRET, loadEnv } from "./env.js";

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
});
