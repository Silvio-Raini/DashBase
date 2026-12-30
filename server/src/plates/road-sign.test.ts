import { describe, expect, it } from "vitest";
import type { CasedText } from "./band-ocr.js";
import type { RgbImage } from "./image.js";
import { isMisreadWord, isMixedCaseSign } from "./road-sign.js";

function line(text: string, confidence = 0.95): CasedText {
    return { text, charConfidences: [...text].map(() => confidence) };
}

const IMAGE: RgbImage = { data: new Uint8Array(200 * 100 * 3), width: 200, height: 100 };

describe("isMisreadWord", () => {
    it.each([
        ["Hausen", "H8US8D"],
        ["Sulza", "SU1Z8"],
        ["Egg", "E99M"],
        ["Route46", "ROUIC46"],
    ])("takes %s garbled as %s for a sign", (text, plate) => {
        expect(isMisreadWord(line(text), plate)).toBe(true);
    });

    it.each([
        ["capitals", "ROCKET", "ROCKET"],
        ["capitals read in lower case", "Rhin", "RHIN"],
        ["look-alike capitals", "Roost", "R005T"],
        ["letters shaped like capitals", "Moos", "M0Q5"],
        ["an overlay across the plate", "island", "B9819BCK"],
        ["a word that starts elsewhere", "Island", "B9819BCK"],
        ["a fragment", "Tag", "T4G7712"],
        ["shared digits", "Tann482", "T8M482"],
        ["a short run beside other text", "TagXY123", "T8GXY9"],
    ])("keeps a plate: %s", (_name, text, plate) => {
        expect(isMisreadWord(line(text), plate)).toBe(false);
    });

    it("ignores weakly read letters", () => {
        expect(isMisreadWord(line("Hausen", 0.6), "H8US8D")).toBe(false);
    });
});

describe("isMixedCaseSign", () => {
    const reader = (texts: (string | null)[]) => {
        let i = 0;
        return async () => {
            const text = texts[i++];
            return text ? line(text) : null;
        };
    };

    it("drops a track when most crops show the word", async () => {
        const read = reader(["Hausen", "Hausen", null, "Hausen"]);
        expect(await isMixedCaseSign([IMAGE, IMAGE, IMAGE], "H8US8D", read)).toBe(true);
    });

    it("keeps a track when only one of two crops shows the word", async () => {
        const read = reader(["Hausen", null, "H8", null]);
        expect(await isMixedCaseSign([IMAGE, IMAGE], "H8US8D", read)).toBe(false);
    });

    it("keeps a crop when another cut confirms the plate", async () => {
        expect(await isMixedCaseSign([IMAGE], "H8US8D", reader(["Hausen", "H8US8D"]))).toBe(false);
    });

    it("keeps a crop without readable text", async () => {
        expect(await isMixedCaseSign([IMAGE], "H8US8D", reader([]))).toBe(false);
    });
});
