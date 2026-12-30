// What the upload tray keeps across a reload in this tab. Only ids and view
// state are stored; the server supplies the recordings themselves.

export interface RememberedRecording {
    id: string;
    isFinished: boolean;
    /** Whether the user opened or closed the steps; null leaves the default. */
    isExpanded: boolean | null;
}

export interface RememberedTray {
    isCollapsed: boolean;
    recordings: RememberedRecording[];
}

const KEY = "dashbase-upload-tray";
/** Matches the server's cap on requested ids. */
const MAX_RECORDINGS = 100;

function readRecording(value: unknown): RememberedRecording | null {
    if (!value || typeof value !== "object") return null;
    const { id, isFinished, isExpanded } = value as Record<string, unknown>;
    if (typeof id !== "string" || id === "") return null;
    return { id, isFinished: isFinished === true, isExpanded: typeof isExpanded === "boolean" ? isExpanded : null };
}

export function loadRememberedTray(): RememberedTray {
    try {
        const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
        if (stored && typeof stored === "object") {
            const { isCollapsed, recordings } = stored as Record<string, unknown>;
            return {
                isCollapsed: isCollapsed === true,
                recordings: (Array.isArray(recordings) ? (recordings as unknown[]) : [])
                    .map(readRecording)
                    .filter((row): row is RememberedRecording => row != null)
                    .slice(-MAX_RECORDINGS),
            };
        }
    } catch {
        // Blocked storage only means finished recordings leave with a reload.
    }
    return { isCollapsed: false, recordings: [] };
}

/** Keeps the newest recordings when there are more than the server answers for. */
export function saveRememberedTray({ isCollapsed, recordings }: RememberedTray): void {
    try {
        if (recordings.length === 0) sessionStorage.removeItem(KEY);
        else
            sessionStorage.setItem(KEY, JSON.stringify({ isCollapsed, recordings: recordings.slice(-MAX_RECORDINGS) }));
    } catch {
        // See loadRememberedTray.
    }
}
