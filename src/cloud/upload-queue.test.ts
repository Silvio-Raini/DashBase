import { describe, expect, it } from "vitest";
import { loadUploadLimit, type QueuedUpload, runUploadQueue } from "./upload-queue.js";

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

describe("upload queue", () => {
    it("allows five uploads at once by default", async () => {
        expect(await loadUploadLimit()).toBe(5);
    });

    it("runs up to the limit and starts the next file when one finishes", async () => {
        const h = harness(["a", "b", "c", "d", "e", "f", "g"].map(video), 5);
        expect(h.running()).toEqual(["a", "b", "c", "d", "e"]);
        await h.finish("c");
        expect(h.running()).toEqual(["a", "b", "d", "e", "f"]);
        for (const name of ["a", "b", "d", "e", "f", "g"]) await h.finish(name);
        await h.queue.drained;
        expect(h.started).toHaveLength(7);
    });

    it("finishes every GPS file before the first recording starts", async () => {
        const h = harness([video("a"), sidecar("x"), video("b"), sidecar("y")], 5);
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
