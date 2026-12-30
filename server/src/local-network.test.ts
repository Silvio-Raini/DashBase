import { describe, expect, it } from "vitest";
import { isLocalRequest, type NetworkPolicy, parseNetworks } from "./local-network.js";

const proxied: NetworkPolicy = { trustProxy: true, publicOrigin: "https://dashbase.example.com", trustedProxies: null };
const direct: NetworkPolicy = { trustProxy: false, publicOrigin: "http://localhost:5173", trustedProxies: null };

function check(policy: NetworkPolicy, peer: string | undefined, headers: Record<string, string> = {}): boolean {
    return isLocalRequest({ headers: new Headers(headers), peer }, policy);
}

describe("local network detection", () => {
    it("recognizes a local client behind a local proxy", () => {
        expect(check(proxied, "172.18.0.2", { "x-forwarded-for": "192.168.1.20" })).toBe(true);
        expect(check(proxied, "::ffff:10.0.1.5", { "x-forwarded-for": "10.0.0.7", "x-real-ip": "10.0.0.7" })).toBe(
            true,
        );
        expect(check(proxied, "127.0.0.1", { "x-forwarded-for": "fd12:3456::7, 172.18.0.3" })).toBe(true);
        expect(check(proxied, "172.18.0.2", { forwarded: 'for="[fd00::1]:4711";proto=https' })).toBe(true);
        expect(check(proxied, "172.18.0.2", { "x-real-ip": "192.168.1.20" })).toBe(true);
    });

    it("treats any Cloudflare or CDN header as remote", () => {
        for (const name of ["cf-ray", "cf-connecting-ip", "cf-visitor", "cf-ipcountry", "cdn-loop", "true-client-ip"]) {
            const headers = { "x-forwarded-for": "172.18.0.9", [name]: "value" };
            expect(check(proxied, "172.18.0.2", headers), name).toBe(false);
            expect(check(direct, "127.0.0.1", { [name]: "value" }), name).toBe(false);
        }
    });

    it("treats a public or unreadable forwarded address as remote", () => {
        for (const value of ["203.0.113.9", "192.168.1.20, 203.0.113.9", "203.0.113.9, 10.0.0.2", "unknown", ""]) {
            expect(check(proxied, "172.18.0.2", { "x-forwarded-for": value }), value).toBe(false);
        }
        expect(check(proxied, "172.18.0.2", { "x-forwarded-for": "2001:db8::1" })).toBe(false);
        expect(check(proxied, "172.18.0.2", { "x-forwarded-for": "100.64.0.1" })).toBe(false);
        expect(check(proxied, "172.18.0.2", { "x-forwarded-for": "10.0.0.7", "x-real-ip": "203.0.113.9" })).toBe(false);
        expect(check(proxied, "172.18.0.2", { forwarded: "proto=https" })).toBe(false);
    });

    it("does not take the proxy's own address for the client", () => {
        expect(check(proxied, "172.18.0.2")).toBe(false);
        expect(check(proxied, "172.18.0.2", { "x-forwarded-proto": "https" })).toBe(false);
    });

    it("ignores forwarded addresses from an untrusted peer", () => {
        expect(check(proxied, "203.0.113.9", { "x-forwarded-for": "192.168.1.20" })).toBe(false);
        const pinned = { ...proxied, trustedProxies: parseNetworks(["172.18.0.2", "10.9.0.0/16"]) };
        expect(check(pinned, "172.18.0.2", { "x-forwarded-for": "192.168.1.20" })).toBe(true);
        expect(check(pinned, "10.9.3.4", { "x-forwarded-for": "192.168.1.20" })).toBe(true);
        expect(check(pinned, "172.18.0.3", { "x-forwarded-for": "192.168.1.20" })).toBe(false);
    });

    it("uses the socket address without a proxy", () => {
        expect(check(direct, "127.0.0.1")).toBe(true);
        expect(check(direct, "::1")).toBe(true);
        expect(check(direct, "::ffff:192.168.0.5")).toBe(true);
        expect(check(direct, "203.0.113.9")).toBe(false);
        expect(check(direct, "172.32.0.1")).toBe(false);
        expect(check(direct, undefined)).toBe(false);
    });

    it("falls back when a proxy appears that is not trusted", () => {
        expect(check(direct, "127.0.0.1", { "x-forwarded-for": "192.168.1.20" })).toBe(false);
        expect(check(direct, "127.0.0.1", { via: "1.1 proxy" })).toBe(false);
        expect(check({ ...direct, publicOrigin: "https://dashbase.example.com" }, "127.0.0.1")).toBe(false);
    });

    it("rejects invalid networks", () => {
        expect(parseNetworks(["proxy.local"])).toBeNull();
        expect(parseNetworks(["10.0.0.0/33"])).toBeNull();
        expect(parseNetworks(["10.0.0.0/"])).toBeNull();
    });
});
