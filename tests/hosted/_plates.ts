import type { Locator, Page } from "@playwright/test";
import { expect } from "../e2e/_fixtures.js";

const OPTIONS_WRAP = "#player-video-analysis-options-wrap";
const OPTIONS_BUTTON = "#player-video-analysis-options";
const OPTIONS_PANEL = "#player-video-analysis-panel";
const PLATE_OUTLINE_OPTION = '[data-option="showPlateOutlines"]';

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

async function activate(page: Page, target: Locator): Promise<void> {
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await target.tap();
    else await target.click();
}

async function activatePlayerControl(page: Page, selector: string, name: string): Promise<void> {
    const control = page.locator(selector);
    await expect(control).not.toHaveAttribute("hidden");
    if ((await control.getAttribute("data-overflow-hidden")) === "true" || !(await control.isVisible())) {
        await activate(page, page.locator("#player-overflow"));
        await activate(page, page.locator("#player-overflow-menu").getByRole("button", { name, exact: true }));
        return;
    }
    await activate(page, control);
}

/** Turns Videoanalyse on so its options, including plate outlines, are reachable. */
export async function enableVideoAnalysis(page: Page, lang: "en" | "de" = "en"): Promise<void> {
    const toggle = page.locator("#player-video-analysis");
    await expect(toggle).not.toHaveAttribute("hidden");
    if ((await toggle.getAttribute("aria-pressed")) === "true") return;
    await activatePlayerControl(page, "#player-video-analysis", lang === "de" ? "Videoanalyse" : "Video analysis");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
}

/** Opens the video analysis options from the player bar or the overflow menu. */
export async function openVideoAnalysisOptions(page: Page, lang: "en" | "de" = "en"): Promise<Locator> {
    const panel = page.locator(OPTIONS_PANEL);
    if (await panel.isVisible()) return panel;
    await enableVideoAnalysis(page, lang);
    const wrap = page.locator(OPTIONS_WRAP);
    await expect(wrap).not.toHaveAttribute("hidden");
    const button = page.locator(OPTIONS_BUTTON);
    if ((await wrap.getAttribute("data-overflow-hidden")) === "true" || !(await button.isVisible())) {
        await activate(page, page.locator("#player-overflow"));
        const name = lang === "de" ? "Optionen für die Videoanalyse" : "Video analysis options";
        await activate(page, page.locator("#player-overflow-menu").getByRole("button", { name }));
    } else {
        await activate(page, button);
    }
    await expect(panel).toBeVisible();
    return panel;
}

/** Turns plate outlines on or off through the video analysis options. */
export async function setPlateOutlines(page: Page, isOn: boolean, lang: "en" | "de" = "en"): Promise<void> {
    const panel = await openVideoAnalysisOptions(page, lang);
    const option = panel.locator(PLATE_OUTLINE_OPTION);
    await expect(option).toBeVisible();
    const checked = (await option.getAttribute("aria-checked")) === "true";
    if (checked !== isOn) await activate(page, option);
    await expect(option).toHaveAttribute("aria-checked", String(isOn));
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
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
