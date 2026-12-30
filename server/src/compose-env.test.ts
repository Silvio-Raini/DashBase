import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPOSE_DEV_COOKIE_SECRET } from "./env.js";

const root = resolve(import.meta.dirname, "../..");
const serverCompose = readFileSync(resolve(root, "docker-compose.yml"), "utf8");
const devCompose = readFileSync(resolve(root, "docker-compose.dev.yml"), "utf8");

describe("compose environment defaults", () => {
    it("starts the server stack without development fallbacks", () => {
        expect(serverCompose).not.toContain("http://localhost:8080");
        expect(serverCompose).not.toContain(COMPOSE_DEV_COOKIE_SECRET);
        expect(serverCompose).toMatch(/DASHBASE_COOKIE_SECRET: \$\{DASHBASE_COOKIE_SECRET:-\}/);
        expect(serverCompose).not.toMatch(/DASHBASE_COOKIE_SECRET:\s*\$\{DASHBASE_COOKIE_SECRET:-[^}]+\}/);
        expect(serverCompose).toContain('DASHBASE_COOKIE_SECURE: "1"');
        expect(serverCompose).toContain('DASHBASE_TRUST_PROXY: "1"');
        expect(serverCompose).not.toMatch(/DASHBASE_COOKIE_SECURE:.*:-0/);
        expect(serverCompose).not.toMatch(/DASHBASE_TRUST_PROXY:.*:-0/);
    });

    it("keeps local development defaults in the dev compose file", () => {
        expect(devCompose).toContain("http://localhost:8080");
        expect(devCompose).toContain("local-compose-dashbase-cookie-secret");
        expect(devCompose).toMatch(/DASHBASE_COOKIE_SECURE:.*:-0/);
        expect(devCompose).toMatch(/DASHBASE_TRUST_PROXY:.*:-0/);
    });

    it("passes the upload limit settings to the container", () => {
        for (const name of ["DASHBASE_UPLOAD_LIMIT", "DASHBASE_LAN_UPLOAD_LIMIT", "DASHBASE_TRUSTED_PROXIES"]) {
            expect(serverCompose, name).toContain(`${name}: \${${name}:-}`);
        }
    });
});
