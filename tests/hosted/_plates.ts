import type { Locator, Page } from "@playwright/test";
import { expect } from "../e2e/_fixtures.js";

/** Viewport point at the center of a plate box in a 640×360 frame. */
export async function pointOnPlate(
    page: Page,
    videoSelector: string,
    box: { x: number; y: number; w: number; h: number },
): Promise<{ x: number; y: number }> {
    return page.evaluate(
        ({ videoSelector, box }) => {
            const video = document.querySelector<HTMLVideoElement>(videoSelector);
            if (!video) throw new Error("missing video");
            const host = video.closest(".video-tile") ?? video;
            const rect = host.getBoundingClientRect();
            const aspect = video.videoWidth / Math.max(1, video.videoHeight);
            const tileAspect = rect.width / Math.max(1, rect.height);
            const disp =
                aspect >= tileAspect
                    ? { x: 0, y: (rect.height - rect.width / aspect) / 2, w: rect.width, h: rect.width / aspect }
                    : { x: (rect.width - rect.height * aspect) / 2, y: 0, w: rect.height * aspect, h: rect.height };
            const frameW = 640;
            const frameH = 360;
            return {
                x: rect.left + disp.x + ((box.x + box.w / 2) / frameW) * disp.w,
                y: rect.top + disp.y + ((box.y + box.h / 2) / frameH) * disp.h,
            };
        },
        { videoSelector, box },
    );
}

export async function waitForVideo(page: Page, selector: string): Promise<void> {
    await expect
        .poll(() =>
            page.evaluate((videoSelector) => {
                const video = document.querySelector<HTMLVideoElement>(videoSelector);
                return video && video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.videoWidth : 0;
            }, selector),
        )
        .toBeGreaterThan(0);
}

/** Opens the plate dialog from the editor sidebar. */
export async function openPlateDialog(page: Page): Promise<Locator> {
    await page.locator("#dashbase-plate-opener").click();
    const dialog = page.locator("#dashbase-plate-editor");
    await expect(dialog).toBeVisible();
    return dialog;
}

export async function closePlateDialog(page: Page): Promise<void> {
    const dialog = page.locator("#dashbase-plate-editor");
    await dialog.locator(".dashbase-plate-close").click();
    await expect(dialog).toHaveCount(0);
}

export async function editPlate(row: Locator): Promise<void> {
    await row.locator(".dashbase-plate-edit").click();
    await expect(row.locator("form")).toBeVisible();
}
