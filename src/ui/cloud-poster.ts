// Cloud editor hook: the signed-in recording can replace its stored poster.
// The player capture menu and the library detail rail call this; the editor
// bridge registers the saver while a cloud recording is open.

import type { Channel } from "../parsers/types.js";

export interface CloudPosterSaver {
    saveChannel(channel: Channel): Promise<void>;
    saveAsset(assetId: string): Promise<void>;
}

let saver: CloudPosterSaver | null = null;

export function setCloudPosterSaver(next: CloudPosterSaver | null): void {
    saver = next;
}

export function cloudPosterAvailable(): boolean {
    return saver !== null;
}

export async function saveCloudPosterChannel(channel: Channel): Promise<void> {
    if (!saver) throw new Error("poster saver missing");
    await saver.saveChannel(channel);
}

export async function saveCloudPosterAsset(assetId: string): Promise<void> {
    if (!saver) throw new Error("poster saver missing");
    await saver.saveAsset(assetId);
}
