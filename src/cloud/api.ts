import { cloudLang } from "./copy.js";

export class ApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
    ) {
        super(code);
    }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    // The server names plate regions in the chosen language.
    if (path.includes("/plates") && !headers.has("accept-language")) headers.set("accept-language", cloudLang());
    let response: Response;
    try {
        response = await fetch(path, { ...init, headers, credentials: "include" });
    } catch {
        throw new ApiError(503, "api_unreachable");
    }
    const text = await response.text();
    let data = {} as T & { error?: string };
    if (text) {
        try {
            data = JSON.parse(text) as T & { error?: string };
        } catch {
            if (response.status >= 500) throw new ApiError(response.status, "api_unreachable");
            throw new ApiError(response.status, "server_error");
        }
    }
    if (!response.ok) {
        throw new ApiError(
            response.status,
            data.error ?? (response.status === 502 || response.status === 503 ? "api_unreachable" : "server_error"),
        );
    }
    return data;
}
