import { api } from "./api.js";

const EXACT = new Set(["dashbase-lang"]);

function wanted(key: string): boolean {
    return EXACT.has(key) || key.startsWith("everydashcam:") || key.startsWith("dc-");
}

function snapshot(): Record<string, string> {
    const document: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !wanted(key)) continue;
        const value = localStorage.getItem(key);
        if (value != null) document[key] = value;
    }
    return document;
}

/** Loads the account document before the editor reads its settings, then writes changes back. */
export async function hydrateAccountSettings(): Promise<void> {
    let document: Record<string, string> = {};
    try {
        const body = await api<{ document: Record<string, string> }>("/api/me/settings", {
            signal: AbortSignal.timeout(2500),
        });
        document = body.document ?? {};
    } catch {
        return;
    }
    for (const [key, value] of Object.entries(document)) {
        if (wanted(key) && typeof value === "string") localStorage.setItem(key, value);
    }
    const write = localStorage.setItem.bind(localStorage);
    const remove = localStorage.removeItem.bind(localStorage);
    let timer = 0;
    const flush = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
            void api("/api/me/settings", { method: "PUT", body: JSON.stringify({ document: snapshot() }) }).catch(
                () => undefined,
            );
        }, 500);
    };
    localStorage.setItem = (key: string, value: string) => {
        write(key, value);
        if (wanted(key)) flush();
    };
    localStorage.removeItem = (key: string) => {
        remove(key);
        if (wanted(key)) flush();
    };
}
