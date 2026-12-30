import { afterEach, describe, expect, it, vi } from "vitest";
import { loadUploadLimit, type QueuedUpload, readUploadLimit, runUploadQueue } from "./upload-queue.js";

interface TestFile extends QueuedUpload {
    name: string;
    isWaiting: boolean;
}

function video(name: string): TestFile {
    return { name, kind: "original", isWaiting: true };
}

function sidecar(name: string): TestFile {
    return { name, kind: "sidecar", isWaiting: true };
}

function harness(files: TestFile[], limit: number) {
    const started: string[] = [];
    const running = new Map<string, () => void>();
    const queue = runUploadQueue(
        {
            waiting: () => files.filter((file) => file.isWaiting),
            run: (file) => {
                file.isWaiting = false;
                started.push(file.name);
                return new Promise<void>((resolve) => running.set(file.name, resolve));
            },
        },
        limit,
    );
    const finish = async (name: string): Promise<void> => {
        running.get(name)?.();
        running.delete(name);
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { queue, started, finish, running: () => [...running.keys()] };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function stubServer(answer: () => Promise<Response>, protocol = "h2"): void {
    vi.stubGlobal("fetch", answer);
    const entry = { name: "", nextHopProtocol: protocol } as unknown as PerformanceEntry;
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([entry]);
}

describe("upload limit", () => {
    it("takes the local limit from the server", async () => {
        stubServer(async () => Response.json({ limit: 10, isLocal: true }));
        expect(await loadUploadLimit()).toEqual({ limit: 10, isLocal: true });
    });

    it("takes the remote limit from the server", async () => {
        stubServer(async () => Response.json({ limit: 2, isLocal: false }));
        expect(await loadUploadLimit()).toEqual({ limit: 2, isLocal: false });
    });

    it("falls back to three when the server gives no usable answer", async () => {
        const fallback = { limit: 3, isLocal: false };
        stubServer(async () => Response.json({ error: "not_found" }, { status: 404 }));
        expect(await loadUploadLimit()).toEqual(fallback);
        stubServer(async () => {
            throw new TypeError("offline");
        });
        expect(await loadUploadLimit()).toEqual(fallback);
        for (const body of [null, {}, { limit: 0 }, { limit: 2.5 }, { limit: "9", isLocal: true }]) {
            expect(readUploadLimit(body, "h2"), JSON.stringify(body)).toEqual(fallback);
        }
    });

    it("goes beyond five only on HTTP/2 or HTTP/3", () => {
        const body = { limit: 12, isLocal: true };
        for (const protocol of ["h2", "h3", "h3-29"]) expect(readUploadLimit(body, protocol).limit, protocol).toBe(12);
        for (const protocol of ["http/1.1", "http/1.0", ""]) {
            expect(readUploadLimit(body, protocol), protocol).toEqual({ limit: 5, isLocal: true });
        }
        expect(readUploadLimit({ limit: 3, isLocal: true }, "http/1.1").limit).toBe(3);
        expect(readUploadLimit({ limit: 8, isLocal: false }, "http/1.1").limit).toBe(5);
        expect(readUploadLimit({ limit: 8, isLocal: false }, "h2").limit).toBe(8);
    });
});

describe("upload queue", () => {
    it("runs up to the limit and starts the next file when one finishes", async () => {
        const h = harness(["a", "b", "c", "d", "e"].map(video), 3);
        expect(h.running()).toEqual(["a", "b", "c"]);
        await h.finish("b");
        expect(h.running()).toEqual(["a", "c", "d"]);
        for (const name of ["a", "c", "d", "e"]) await h.finish(name);
        await h.queue.drained;
        expect(h.started).toHaveLength(5);
    });

    it("finishes every GPS file before the first recording starts", async () => {
        const h = harness([video("a"), sidecar("x"), video("b"), sidecar("y")], 3);
        expect(h.running()).toEqual(["x", "y"]);
        await h.finish("x");
        expect(h.running(), "recordings wait for the last GPS file").toEqual(["y"]);
        await h.finish("y");
        expect(h.running()).toEqual(["a", "b"]);
    });

    it("holds waiting recordings for a GPS file added later", async () => {
        const files = [video("a"), video("b"), video("c")];
        const h = harness(files, 2);
        files.push(sidecar("x"));
        h.queue.fill();
        await h.finish("a");
        expect(h.running()).toEqual(["b", "x"]);
        await h.finish("b");
        expect(h.running()).toEqual(["x"]);
        await h.finish("x");
        expect(h.running()).toEqual(["c"]);
    });

    it("starts added files in free slots right away", () => {
        const files = [video("a")];
        const h = harness(files, 3);
        files.push(video("b"));
        h.queue.fill();
        expect(h.running()).toEqual(["a", "b"]);
    });

    it("does not start a running file again while it waits to retry", () => {
        const file = video("a");
        const h = harness([file], 3);
        file.isWaiting = true;
        h.queue.fill();
        expect(h.started).toEqual(["a"]);
    });

    it("keeps one upload running for an unusable limit", () => {
        expect(harness([video("a"), video("b")], 0).running()).toEqual(["a"]);
        expect(harness([video("a"), video("b")], Number.NaN).running()).toEqual(["a", "b"]);
    });
});
