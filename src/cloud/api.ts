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
    const response = await fetch(path, { ...init, headers, credentials: "include" });
    const text = await response.text();
    const data = text ? (JSON.parse(text) as T & { error?: string }) : ({} as T);
    if (!response.ok) throw new ApiError(response.status, (data as { error?: string }).error ?? "server_error");
    return data;
}
