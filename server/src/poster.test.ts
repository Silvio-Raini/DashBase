import { describe, expect, it } from "vitest";
import { isJpeg, posterStorageKeyFor } from "./poster.js";

describe("poster helpers", () => {
    it("keeps the existing poster key so a replacement overwrites the same file", () => {
        expect(
            posterStorageKeyFor({
                storageKey: "users/u/assets/a/clip.mp4",
                posterStorageKey: "users/u/assets/a/clip.mp4.poster.jpg",
            }),
        ).toBe("users/u/assets/a/clip.mp4.poster.jpg");
    });

    it("names a missing poster after the recording object", () => {
        expect(posterStorageKeyFor({ storageKey: "users/u/assets/a/clip.mp4", posterStorageKey: null })).toBe(
            "users/u/assets/a/clip.mp4.poster.jpg",
        );
    });

    it("accepts JPEG start markers and rejects other bytes", () => {
        expect(isJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBe(true);
        expect(isJpeg(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
        expect(isJpeg(new Uint8Array())).toBe(false);
    });
});
