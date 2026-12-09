import { describe, expect, it } from "vitest";
import { hashPassword, hashToken, signShareGrant, verifyPassword, verifyShareGrant } from "./crypto.js";
import { acceptUpload, planParts, quotaAllows, safeFilename } from "./files.js";

describe("passwords", () => {
    it("round-trips a password and rejects a different one", async () => {
        const stored = await hashPassword("correct horse battery");
        expect(await verifyPassword("correct horse battery", stored)).toBe(true);
        expect(await verifyPassword("wrong horse battery", stored)).toBe(false);
        expect(await verifyPassword("correct horse battery", "nope")).toBe(false);
    });
});

describe("share grants", () => {
    it("accepts a matching unexpired grant and rejects the rest", () => {
        const hash = hashToken("token");
        const grant = signShareGrant("secret-secret-secret-secret-secret", hash, 5_000);
        expect(verifyShareGrant("secret-secret-secret-secret-secret", grant, hash, 4_000)).toBe(true);
        expect(verifyShareGrant("secret-secret-secret-secret-secret", grant, hash, 5_001)).toBe(false);
        expect(verifyShareGrant("other-secret-other-secret-other", grant, hash, 4_000)).toBe(false);
    });
});

describe("uploads", () => {
    it("keeps a basename and rejects executables", () => {
        expect(safeFilename("C:\\card\\Front\\clip.mp4")).toBe("clip.mp4");
        expect(acceptUpload("clip.mp4", "application/octet-stream")).toBe("video/mp4");
        expect(acceptUpload("run.exe", "application/octet-stream")).toBeNull();
        expect(acceptUpload("page.html", "text/html")).toBeNull();
    });

    it("plans multipart sizes inside the S3 part cap", () => {
        expect(planParts(10)).toEqual({ partSize: 16 * 1024 * 1024, partCount: 1 });
        expect(planParts(0)).toBeNull();
        const huge = planParts(16 * 1024 * 1024 * 10001);
        expect(huge?.partCount).toBeLessThanOrEqual(10000);
    });

    it("rejects uploads that would pass the quota", () => {
        expect(quotaAllows(40, 10, 50)).toBe(true);
        expect(quotaAllows(40, 11, 50)).toBe(false);
    });
});
