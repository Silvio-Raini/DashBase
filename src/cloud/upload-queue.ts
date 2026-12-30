// Decides which files of the upload queue run and how many at once.

import { createLogger } from "../log.js";
import { ApiError, api } from "./api.js";

/** Matches the default in server/src/upload-limit.ts. */
const DEFAULT_UPLOAD_LIMIT = 3;
// HTTP/1.1 opens six connections per host; more uploads would hold up every other request.
const HTTP1_UPLOAD_LIMIT = 5;
const LIMIT_PATH = "/api/upload-limit";
const LIMIT_TIMEOUT_MS = 3000;

const log = createLogger("upload-queue");

export interface UploadLimit {
    limit: number;
    /** The server saw this browser in its local network. */
    isLocal: boolean;
}

const FALLBACK: UploadLimit = { limit: DEFAULT_UPLOAD_LIMIT, isLocal: false };

function protocolOf(entry: PerformanceEntry | undefined): string {
    const protocol = entry && "nextHopProtocol" in entry ? entry.nextHopProtocol : "";
    return typeof protocol === "string" ? protocol : "";
}

/**
 * Watches which protocol the browser speaks to the server. The server cannot
 * tell, because a proxy in between often uses another one.
 */
function watchProtocol(): { read(): string; stop(): void } {
    let seen = "";
    const take = (entries: PerformanceEntryList): void => {
        for (const entry of entries) {
            if (entry.name.endsWith(LIMIT_PATH)) seen = protocolOf(entry) || seen;
        }
    };
    // An observer still reports after the resource timing buffer is full.
    let observer: PerformanceObserver | null = null;
    try {
        observer = new PerformanceObserver((list) => take(list.getEntries()));
        observer.observe({ type: "resource" });
    } catch {
        observer = null;
    }
    return {
        read: () => {
            take(observer?.takeRecords() ?? []);
            // The entry of this request can arrive after its response was read.
            return seen || protocolOf(performance.getEntriesByType?.("navigation")[0]);
        },
        stop: () => observer?.disconnect(),
    };
}

/** Reads the server's answer. Anything unexpected gives the default. */
export function readUploadLimit(body: unknown, protocol: string): UploadLimit {
    if (!body || typeof body !== "object") return FALLBACK;
    const { limit, isLocal } = body as { limit?: unknown; isLocal?: unknown };
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) return FALLBACK;
    // A browser that does not report the protocol stays at the HTTP/1.1 cap too.
    const isMultiplexed = /^(?:h2|h3)/i.test(protocol);
    return {
        limit: isMultiplexed ? limit : Math.min(limit, HTTP1_UPLOAD_LIMIT),
        isLocal: isLocal === true,
    };
}

/** How many files upload at the same time. Asked whenever the queue starts. */
export async function loadUploadLimit(): Promise<UploadLimit> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIMIT_TIMEOUT_MS);
    const protocol = watchProtocol();
    try {
        const body = await api<unknown>(LIMIT_PATH, { signal: controller.signal });
        return readUploadLimit(body, protocol.read());
    } catch (err) {
        log.warn("upload limit unavailable", { code: err instanceof ApiError ? err.code : "unknown" });
        return FALLBACK;
    } finally {
        clearTimeout(timer);
        protocol.stop();
    }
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
