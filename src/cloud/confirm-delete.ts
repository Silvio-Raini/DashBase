import { confirmDelete, type DeleteConfirmation } from "../ui/confirm-delete-modal.js";
import { libraryTitle } from "./asset-display.js";
import { ct, ctName } from "./copy.js";

interface NamedRecording {
    filename: string;
    description?: string | null;
}

/** Delete confirmation with the cancel label of the DashBase pages. */
export function confirmCloudDelete(request: Omit<DeleteConfirmation, "cancelLabel">): Promise<boolean> {
    return confirmDelete({ ...request, cancelLabel: ct("confirmCancel") });
}

export function recordingSubject(recording: NamedRecording): Pick<DeleteConfirmation, "subject" | "detail"> {
    return { subject: libraryTitle(recording.description) || recording.filename, detail: recording.filename };
}

export function confirmDeleteRecording(recording: NamedRecording, opener: HTMLElement): Promise<boolean> {
    return confirmCloudDelete({
        title: ct("deleteRecordingTitle"),
        ...recordingSubject(recording),
        body: ct("deleteRecordingBody"),
        confirmLabel: ct("remove"),
        opener,
    });
}

export function confirmRemoveFromPlaylist(
    recording: NamedRecording,
    playlistName: string,
    opener: HTMLElement,
): Promise<boolean> {
    return confirmCloudDelete({
        title: ct("removeFromPlaylistTitle"),
        ...recordingSubject(recording),
        body: ctName("removeFromPlaylistBody", playlistName),
        confirmLabel: ct("confirmRemove"),
        opener,
    });
}

export function confirmDeletePlate(number: string, country: string | undefined, opener: HTMLElement): Promise<boolean> {
    return confirmCloudDelete({
        title: ct("deletePlateTitle"),
        subject: number,
        detail: country,
        body: ct("deletePlateBody"),
        confirmLabel: ct("remove"),
        opener,
    });
}
