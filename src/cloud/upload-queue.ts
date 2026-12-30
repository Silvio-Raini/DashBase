// Decides which files of the upload queue run and how many at once.

const DEFAULT_UPLOAD_LIMIT = 5;

/**
 * How many files upload at the same time. Asked once whenever the queue
 * starts, so the answer can come from the server.
 * TODO: let the server raise this limit for a direct connection in the local network.
 */
export async function loadUploadLimit(): Promise<number> {
    return DEFAULT_UPLOAD_LIMIT;
}

export interface QueuedUpload {
    kind: "original" | "sidecar";
}

export interface UploadQueueSource<T extends QueuedUpload> {
    /** Files waiting to start, in order. May include files that are running. */
    waiting(): readonly T[];
    /** Settles once the file is finished or given up. Must not reject. */
    run(file: T): Promise<void>;
}

export interface UploadQueue {
    /** Starts waiting files in free slots. */
    fill(): void;
    /** Resolves once nothing runs and nothing waits. */
    drained: Promise<void>;
}

/**
 * Runs waiting files, at most `limit` at once. GPS files apply to every
 * recording of the batch, so no recording starts while one of them is
 * waiting or running.
 */
export function runUploadQueue<T extends QueuedUpload>(source: UploadQueueSource<T>, limit: number): UploadQueue {
    const slots = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : DEFAULT_UPLOAD_LIMIT;
    const running = new Set<T>();
    let isDrained = false;
    let finish = (): void => undefined;
    const drained = new Promise<void>((resolve) => {
        finish = resolve;
    });
    const fill = (): void => {
        if (isDrained) return;
        const waiting = source.waiting().filter((file) => !running.has(file));
        const sidecars = waiting.filter((file) => file.kind === "sidecar");
        const hasSidecar = sidecars.length > 0 || [...running].some((file) => file.kind === "sidecar");
        for (const file of (hasSidecar ? sidecars : waiting).slice(0, Math.max(0, slots - running.size))) {
            running.add(file);
            void source.run(file).finally(() => {
                running.delete(file);
                fill();
            });
        }
        if (running.size === 0) {
            isDrained = true;
            finish();
        }
    };
    fill();
    return { fill, drained };
}
