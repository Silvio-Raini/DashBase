// Download and restore of a notes backup from settings. Works before the
// editor loads; the notes-file replica in annotations-sidecar.ts hooks in
// once the editor wires it.

import { downloadBlob } from "../download.js";
import { createLogger } from "../log.js";
import { buildSidecarPayload, notesBackupFilename, parseSidecarPayload } from "../persist/annotations.js";
import { listFolders } from "../persist/folders.js";
import type { AnnotationRecord } from "../persist/types.js";
import {
    allAnnotationRecords,
    applyMergedRecords,
    ensureAnnotationsLoaded,
    persistImportedRecords,
    rebindFolderAnnotations,
} from "./annotations.js";
import { notify } from "./notifications.js";

interface NotesBackupReplica {
    merge: (records: readonly AnnotationRecord[]) => Promise<boolean>;
    onImported: () => Promise<void>;
}

const log = createLogger("notes-backup");

let replica: NotesBackupReplica | null = null;
let hasUnreplicatedImport = false;

/** Hands merging and replication to the notes-file sidecar. */
export function registerNotesBackupReplica(next: NotesBackupReplica | null): void {
    replica = next;
    if (next && hasUnreplicatedImport) {
        hasUnreplicatedImport = false;
        void next.onImported();
    }
}

export async function liveFolderIdSet(extraFolderId?: string): Promise<Set<string>> {
    let ids: Set<string>;
    try {
        ids = new Set((await listFolders()).map((folder) => folder.id));
    } catch {
        // A transient IndexedDB failure must not detach otherwise valid local
        // ownership while importing a file. Dead ids can be cleaned up the
        // next time the folder store is available.
        ids = new Set(
            allAnnotationRecords()
                .map((record) => record.folderId)
                .filter(Boolean),
        );
    }
    if (extraFolderId) ids.add(extraFolderId);
    return ids;
}

export function portableRecords(
    records: readonly AnnotationRecord[],
    liveFolderIds: ReadonlySet<string>,
): AnnotationRecord[] {
    return records.map((record) =>
        liveFolderIds.has(record.folderId) ? record : record.folderId === "" ? record : { ...record, folderId: "" },
    );
}

/** Merges records and rebinds them to live folders. Returns the change count. */
export function mergeAnnotationRecords(records: AnnotationRecord[], liveFolderIds: ReadonlySet<string>): number {
    let changed = applyMergedRecords(records, { preserveFolderIds: liveFolderIds });
    for (const folderId of liveFolderIds) changed += rebindFolderAnnotations(folderId, liveFolderIds);
    return changed;
}

function currentReplica(): NotesBackupReplica | null {
    return replica;
}

async function mergeBackup(records: readonly AnnotationRecord[]): Promise<boolean> {
    if (replica) return replica.merge(records);
    const liveFolderIds = await liveFolderIdSet();
    const lateReplica = currentReplica();
    if (lateReplica) return lateReplica.merge(records);
    return mergeAnnotationRecords(portableRecords(records, liveFolderIds), liveFolderIds) > 0;
}

export async function downloadPortableNotesBackup(): Promise<void> {
    await ensureAnnotationsLoaded();
    const records = allAnnotationRecords();
    if (records.length === 0) {
        notify({ severity: "info", messageKey: "sidecar.exportEmpty" });
        return;
    }
    const blob = new Blob([JSON.stringify(buildSidecarPayload(records, Date.now()))], { type: "application/json" });
    downloadBlob(blob, notesBackupFilename());
    notify({ severity: "info", messageKey: "sidecar.exported" });
}

export async function importPortableNotesBackup(file: File): Promise<boolean> {
    await ensureAnnotationsLoaded();
    let parsed: ReturnType<typeof parseSidecarPayload>;
    try {
        parsed = parseSidecarPayload(await file.text());
    } catch (err) {
        log.warn("portable notes backup read failed", { err: err instanceof Error ? err.message : String(err) });
        notify({ severity: "error", messageKey: "sidecar.importFailed" });
        return false;
    }
    if (!parsed) {
        notify({ severity: "error", messageKey: "sidecar.notOurFile" });
        return false;
    }
    const changed = await mergeBackup(parsed.records);
    if (!(await persistImportedRecords(parsed.records))) {
        notify({ severity: "error", messageKey: "annotations.browserSaveFailed" });
        return false;
    }
    notify({ severity: "info", messageKey: "sidecar.imported", messageParams: { n: parsed.records.length } });
    if (parsed.rejectedEntries > 0) {
        notify({
            severity: "error",
            messageKey: "sidecar.partialReadOnly",
            messageParams: { n: parsed.rejectedEntries },
        });
    } else if (changed) {
        if (replica) await replica.onImported();
        else hasUnreplicatedImport = true;
    }
    return parsed.rejectedEntries === 0;
}
