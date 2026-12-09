export interface CloudApproveRequest {
    startSec: number;
    endSec: number | null;
}

export type CloudApprove = (request: CloudApproveRequest) => Promise<void>;

let current: CloudApprove | null = null;
let blocked = false;
let saveSuppressed = false;
let prompt: (() => void) | null = null;
let afterDescribe: (() => Promise<void>) | null = null;

export function setCloudApprove(handler: CloudApprove | null): void {
    current = handler;
    if (!handler) afterDescribe = null;
}

export function cloudApprove(): CloudApprove | null {
    return current;
}

export function setCloudApproveBlocked(value: boolean): void {
    blocked = value;
}

export function cloudApproveBlocked(): boolean {
    return blocked;
}

/** Opens the description dialog when Freischalten is used before a description exists. */
export function setCloudApprovePrompt(handler: (() => void) | null): void {
    prompt = handler;
}

export function cloudApprovePrompt(): (() => void) | null {
    return prompt;
}

/** Continues Freischalten after the user saves a missing description. */
export function setCloudApproveAfterDescribe(handler: (() => Promise<void>) | null): void {
    afterDescribe = handler;
}

export function takeCloudApproveAfterDescribe(): (() => Promise<void>) | null {
    const next = afterDescribe;
    afterDescribe = null;
    return next;
}

/** Approved cloud videos are played back here. Their save action must not encode a new file. */
export function setCloudSaveSuppressed(value: boolean): void {
    saveSuppressed = value;
}

export function cloudSaveSuppressed(): boolean {
    return saveSuppressed;
}
