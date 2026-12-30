import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRememberedTray, saveRememberedTray } from "./upload-tray-memory.js";

const stored = new Map<string, string>();

beforeEach(() => {
    stored.clear();
    vi.stubGlobal("sessionStorage", {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("upload tray memory", () => {
    it("returns the remembered recordings and forgets an emptied tray", () => {
        const tray = {
            isCollapsed: true,
            recordings: [
                { id: "a", isFinished: true, isExpanded: true },
                { id: "b", isFinished: false, isExpanded: null },
            ],
        };
        saveRememberedTray(tray);
        expect(loadRememberedTray()).toEqual(tray);
        saveRememberedTray({ isCollapsed: true, recordings: [] });
        expect(stored.size).toBe(0);
        expect(loadRememberedTray()).toEqual({ isCollapsed: false, recordings: [] });
    });

    it("keeps the newest hundred recordings", () => {
        const recordings = Array.from({ length: 120 }, (_, i) => ({ id: `${i}`, isFinished: true, isExpanded: null }));
        saveRememberedTray({ isCollapsed: false, recordings });
        expect(loadRememberedTray().recordings).toEqual(recordings.slice(20));
    });

    it("ignores unreadable entries", () => {
        stored.set("dashbase-upload-tray", "{");
        expect(loadRememberedTray().recordings).toEqual([]);
        stored.set("dashbase-upload-tray", JSON.stringify({ recordings: [null, { id: 4 }, { id: "a" }] }));
        expect(loadRememberedTray().recordings).toEqual([{ id: "a", isFinished: false, isExpanded: null }]);
    });
});
