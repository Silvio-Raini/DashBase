import { describe, expect, it } from "vitest";
import { type Ballot, majority, plateDistance, voteCharacters } from "./vote.js";

function ballot(text: string, confidence = 0.95): Ballot {
    return { text, confidence, charConfidences: [...text].map(() => confidence) };
}

describe("voteCharacters", () => {
    it("takes the majority at each position, even when no ballot has the result", () => {
        const vote = voteCharacters([ballot("XBC123"), ballot("AXC123"), ballot("ABX123")]);
        expect(vote).toMatchObject({ text: "ABC123", voters: 3 });
        expect(vote!.confidence).toBeCloseTo(0.95 * (5 / 6));
    });

    it("breaks a tie by confidence", () => {
        expect(voteCharacters([ballot("ABC123", 0.8), ballot("ABD123", 0.99)])?.text).toBe("ABD123");
    });

    it("votes among the most common length", () => {
        const vote = voteCharacters([ballot("ABC12", 1), ballot("ABC123"), ballot("ABC123")]);
        expect(vote).toMatchObject({ text: "ABC123", voters: 2 });
    });

    it("returns null without ballots", () => {
        expect(voteCharacters([])).toBeNull();
    });
});

describe("majority", () => {
    it("returns the most frequent value and nothing on a tie", () => {
        expect(majority(["a", "b", "b"])).toBe("b");
        expect(majority(["a", "b"])).toBeNull();
        expect(majority([])).toBeNull();
    });
});

describe("plateDistance", () => {
    it("counts edits", () => {
        expect(plateDistance("ABC123", "ABC123")).toBe(0);
        expect(plateDistance("ABC123", "ABD123")).toBe(1);
        expect(plateDistance("ABC123", "AC123")).toBe(1);
    });
});
