import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import {
    DESKTOP,
    MOBILE,
    SAMPLE_HEVC,
    expect,
    gotoApp,
    loadTrip,
    presetLocalStorage,
    shot,
    test,
} from "./_fixtures.js";
import { checkFeedbackStructureReport, openFeedbackModal, writeFeedbackStructureCard } from "./_feedback-structure.js";

async function openContextFeedback(page: Page, preset: "gps" | "cameras", recognitionIssue?: string): Promise<void> {
    await page.evaluate(
        ({ preset, recognitionIssue }) => {
            const button = document.createElement("button");
            button.className = "feedback-link";
            button.dataset.feedbackPreset = preset;
            if (recognitionIssue) button.dataset.recognitionIssue = recognitionIssue;
            document.body.append(button);
            button.click();
            button.remove();
        },
        { preset, recognitionIssue },
    );
    await expect(page.locator("#feedback-modal")).toBeVisible();
}

test.describe("contextual feedback", () => {
    test.beforeEach(async ({ page }) => {
        await presetLocalStorage(page);
        await page.setViewportSize(DESKTOP);
    });

    test("folder input reports excluded paths while loading hidden GPS telemetry", async ({ page }, info) => {
        const directory = info.outputPath("card");
        writeFeedbackStructureCard(directory);
        await gotoApp(page, "en");
        await page.locator("#folder-input").setInputFiles(directory);
        await checkFeedbackStructureReport(page);
    });

    test("GPS help explains where to look and that the report is only saved", async ({ page }) => {
        await gotoApp(page, "en");
        await openContextFeedback(page, "gps");
        await expect(page.locator("#feedback-context-hint")).toContainText(
            "GPS data in separate files beside the videos",
        );
        await expect(page.locator("#feedback-step-report")).toContainText("DashBase doesn't send it");
        await expect(page.locator("#feedback-primary")).toBeFocused();
        await expect(page.locator("#feedback-modal")).toHaveCSS("opacity", "1");
        await shot(page, "feedback-gps-report-en");

        await page.locator("#feedback-cancel").click();
        await openFeedbackModal(page);
        await expect(page.locator("#feedback-step-report")).toBeVisible();
        await expect(page.locator("#feedback-context-hint")).toBeHidden();
    });

    test("camera help fits a narrow Russian screen", async ({ page }) => {
        await page.setViewportSize(MOBILE);
        await gotoApp(page, "ru");
        await openContextFeedback(page, "cameras");
        await expect(page.locator("#feedback-context-hint")).toContainText("Добавь файлы всех камер, не меняя их");
        await expect(page.locator("#feedback-step-report")).toContainText("DashBase его не отправляет");
        const card = page.locator(".feedback-modal-card");
        expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await expect(page.locator("#feedback-modal")).toHaveCSS("opacity", "1");
        await shot(page, "feedback-cameras-report-ru-mobile");
    });

    test("large recognition reports keep the complete file list", async ({ page }) => {
        await gotoApp(page, "en");
        const files = Array.from({ length: 600 }, (_, index) => `recordings/front/clip-${index}.MP4`);
        const finalFile = "recordings/rear/final-affected-recording.MP4";
        const issue = `gps extraction failed:\n${files.join("\n")}\n\nrecognized cameras remain unpaired:\n${finalFile}`;
        await openContextFeedback(page, "gps", issue);
        const downloadPromise = page.waitForEvent("download");
        await page.locator("#feedback-primary").click();
        const report = readFileSync(await (await downloadPromise).path(), "utf8");
        expect(report).toContain(issue);
    });

    test("report records what each browser decode api says about the open recording", async ({ page }) => {
        await gotoApp(page, "en");
        await loadTrip(page, SAMPLE_HEVC);
        await openContextFeedback(page, "gps");
        // The probe settles in the background while the dialog is open.
        await expect
            .poll(() =>
                page.evaluate(() =>
                    window.__everydashcam.dumpLog().some((entry) => entry.msg === "playback probe settled"),
                ),
            )
            .toBe(true);

        const downloadPromise = page.waitForEvent("download");
        await page.locator("#feedback-primary").click();
        const report = readFileSync(await (await downloadPromise).path(), "utf8");
        expect(report, "files list the codec string and frame size").toMatch(/ · hevc hev1\.[\w.]+ \d+x\d+/);
        expect(report).toContain("== playback probe ==\nfile: sample-hev1.mp4\ncodec string: hev1.");
        expect(report).toMatch(/\nvideo element canPlayType: (probably|maybe|no)\n/);
        expect(report).toMatch(/\nMediaSource\.isTypeSupported: (yes|no)\n/);
        expect(report).toMatch(/\nWebCodecs isConfigSupported: (supported|unsupported)\n/);
        expect(report).toMatch(/\nmediaCapabilities\.decodingInfo: (supported, .+|unsupported)\n/);
    });

    test("download retains the context captured when the dialog opened", async ({ page }) => {
        await gotoApp(page, "en");
        await loadTrip(page);
        const original = await page.evaluate(() => {
            const { state, dom } = window.__everydashcam;
            dom.player.pause();
            const active = state.active!;
            const frame = state.trips[active.trip]!.frames[active.frame]!;
            return {
                file: frame.channels.front!.file.name,
                trip: active.trip,
                frame: active.frame,
            };
        });
        await openContextFeedback(page, "gps", "embedded GPS reader failed for the open trip");
        await page.evaluate(() => {
            const { state } = window.__everydashcam;
            state.active = null;
            state.lastIngestFiles = [];
            state.lastIngestStructure = [];
        });

        const downloadPromise = page.waitForEvent("download");
        await page.locator("#feedback-primary").click();
        const download = await downloadPromise;
        const report = readFileSync(await download.path(), "utf8");
        expect(report).toContain("startup capabilities:");
        expect(report).toContain("== graphics ==\ncontext: webgl2");
        expect(report).toMatch(/\nrenderer: (?!unavailable).+/);
        expect(report).toContain("Video encoder implementation and driver: not exposed by WebCodecs.");
        expect(report).toContain("== recognition issue ==\nembedded GPS reader failed for the open trip");
        expect(report).toContain(`File: ${original.file}`);
        expect(report).toContain(`active: trip ${original.trip} / frame ${original.frame}`);
        expect(report).toContain("DashBase camera report");
        await expect(page.locator("#feedback-saved-name")).toContainText(download.suggestedFilename());

        await page.locator("#feedback-cancel").click();
        await openContextFeedback(page, "gps");
        await expect(page.locator("#feedback-step-report")).toBeVisible();
        await expect(page.locator("#feedback-post-download")).toBeHidden();
    });
});
