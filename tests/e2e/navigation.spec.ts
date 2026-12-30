// Navigation / shell / i18n flows that need no trip loaded: landing copy per
// locale, root redirect, the language switcher, and the settings
// & feedback modals. All assertion-driven; the console/pageerror sentinel in
// the fixture turns any uncaught error on these surfaces into a failure.

import { readFileSync } from "node:fs";

import type { Page } from "@playwright/test";
import { enDict } from "../../src/i18n/en.js";
import { LANGS } from "../../src/i18n/languages.js";

import { openFeedbackModal } from "./_feedback-structure.js";
import { acceptDelete, expect, gotoApp, loadTrip, presetLocalStorage, shot, test } from "./_fixtures.js";
import { DESKTOP } from "./_fixtures.js";

test.describe("navigation & shell", () => {
    test.beforeEach(async ({ page }) => {
        await presetLocalStorage(page);
        await page.setViewportSize(DESKTOP);
    });

    test("/en/ landing renders English hero copy", async ({ page }) => {
        await gotoApp(page, "en");
        await expect(page.locator("#landing")).toBeVisible();
        await expect(page.locator("#landing h1")).toHaveText(enDict["portable.open.title"]);
        await shot(page, "nav-01-landing-en");
    });

    test("landing topbar becomes elevated after scrolling", async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 260 });
        await gotoApp(page, "en");
        const landing = page.locator("#landing");
        const topbar = page.locator(".topbar");

        await expect(
            topbar.locator(".dc-mark"),
            "the brand remains visible on the uninterrupted surface",
        ).toBeVisible();
        const landingBackground = await landing.evaluate((element) => getComputedStyle(element).backgroundColor);
        await expect
            .poll(() => topbar.evaluate((element) => getComputedStyle(element).backgroundColor), {
                message: "topbar shares the untouched landing background",
            })
            .toBe(landingBackground);

        await landing.evaluate((element) => {
            element.scrollTop = 32;
        });
        await expect(page.locator("body")).toHaveClass(/landing-scrolled/);
        await expect
            .poll(() => topbar.evaluate((element) => getComputedStyle(element).backgroundColor), {
                message: "scrolled topbar restores its elevated surface",
            })
            .not.toBe(landingBackground);
    });

    test("/ru/ landing renders Cyrillic hero copy", async ({ page }) => {
        await gotoApp(page, "ru");
        await expect(page.locator("#landing")).toBeVisible();
        await expect(page.locator("#landing h1")).toContainText(/[а-яё]/i);
        await shot(page, "nav-02-landing-ru");
    });

    test("404 stays in the requested language and fits a narrow screen", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        for (const { code } of LANGS) {
            await page.goto(`/404.html?lang=${code}`);
            await expect(page.locator("html")).toHaveAttribute("lang", code);
            await expect(page.locator("article:visible")).toHaveCount(1);
            const article = page.locator(`article[data-lang="${code}"]`);
            await expect(article.locator("h1")).toBeVisible();
            await expect(article.getByRole("link")).toHaveAttribute("href", `/${code}/`);
            await expect(page.locator(".topbar a")).toHaveAttribute("href", `/${code}/`);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
        }
    });

    test("root / redirects to a locale home", async ({ page }) => {
        await page.goto("/");
        await page.waitForURL(/\/(en|ru|de|es|fr|pt|zh|ja|ko|pl)\/$/, { timeout: 5000 });
        expect(page.url()).toMatch(/\/[a-z]{2}\/$/);
    });

    test("language switcher swaps the page to Russian", async ({ page }) => {
        await gotoApp(page, "en");
        await page.locator("#lang-toggle").click();
        await expect(page.locator("#lang-menu")).toBeVisible();
        const ruItem = page.locator('#lang-menu [data-lang="ru"]').first();
        await expect(ruItem, "the menu must offer Russian").toBeVisible();
        await ruItem.click();
        await page.waitForURL(/\/ru\//, { timeout: 5000 });
        await expect(page.locator("#landing h1")).toContainText(/[а-яё]/i);
        await shot(page, "nav-04-lang-switched");
    });

    test("settings modal exposes units + version", async ({ page }) => {
        await gotoApp(page, "en");
        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();
        await expect(page.locator("#settings-units-select")).toBeVisible();
        await expect(page.locator("#settings-notes-export-btn")).toBeVisible();
        await expect(page.locator("#settings-notes-import-btn")).toBeVisible();
        await expect(page.locator("#settings-version-value, #settings-reset-btn")).toHaveCount(0);
        await shot(page, "nav-05-settings-modal");
    });

    test("settings modal reports cache usage and clears it", async ({ page }) => {
        await gotoApp(page, "en");
        // A populated cache is the whole point: an empty profile would show the
        // same "0 clips" readout before and after the clear, proving nothing.
        await loadTrip(page);
        // The write-back is fire-and-forget off the ingest path - wait for it
        // to land before the modal snapshots the stats.
        await expect
            .poll(() => storedIndexCacheEntryCount(page), { message: "ingest must persist index-cache entries" })
            .toBeGreaterThan(0);

        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();
        const usage = page.locator("#settings-cache-usage-value");
        await expect(usage, "the readout reflects the populated cache").toContainText(/· [1-9]\d* clips?/);
        await expect(page.locator("#settings-cache-limit-input")).toHaveValue("128");

        const clearBtn = page.locator("#settings-cache-clear-btn");
        await clearBtn.click();
        await acceptDelete(page);
        await expect(usage, "the readout drops to empty after the wipe").toContainText(/· 0 clips/);
        await expect(clearBtn, "re-enabled once the wipe settles").toBeEnabled();
        expect(await storedIndexCacheEntryCount(page), "the store itself is empty").toBe(0);
    });

    test("feedback modal opens and cancels", async ({ page }) => {
        await gotoApp(page, "en");
        await expect(page.locator("#feedback-btn")).toHaveCount(0);
        await openFeedbackModal(page);
        await expect(page.locator("#feedback-modal")).toBeVisible();
        await page.locator("#feedback-cancel").click();
        await expect(page.locator("#feedback-modal")).toBeHidden();
    });

    test("feedback dialog saves the .txt report and offers no address", async ({ page }) => {
        await gotoApp(page, "en");
        await openFeedbackModal(page);
        await expect(page.locator("#feedback-step-report")).toBeVisible();
        // No card loaded here -> the "open my card first" callout is offered.
        await expect(page.locator("#feedback-noingest")).toBeVisible();
        await expect(page.locator('#feedback-modal a[href^="mailto:"]')).toHaveCount(0);
        await shot(page, "nav-06-feedback-report");

        const downloadPromise = page.waitForEvent("download");
        await page.locator("#feedback-primary").click();
        const download = await downloadPromise;
        // Single plain-text report - no zip, no JSON.
        expect(download.suggestedFilename()).toMatch(/^dashbase-report-.+\.txt$/);
        const reportPath = await download.path();
        const report = readFileSync(reportPath, "utf8");
        expect(report.startsWith("DashBase — technical details"), "report leads with its header").toBe(true);
        expect(report).toContain("== environment ==");
        expect(report).not.toContain("@everydashcam.app");

        await expect(page.locator("#feedback-post-download")).toBeVisible();
        await expect(page.locator("#feedback-saved-name")).toContainText(download.suggestedFilename());
        await shot(page, "nav-07-feedback-saved");
    });

    test("no-recordings modal routes into the feedback form", async ({ page }) => {
        await gotoApp(page, "en");
        // The modal only appears after a failed ingest; unhide it directly to
        // exercise the .feedback-link routing wired in feedback.ts.
        await page.evaluate(() => document.getElementById("no-recordings-modal")?.removeAttribute("hidden"));
        await expect(page.locator("#no-recordings-modal")).toBeVisible();
        await page.locator("#no-recordings-help").click();
        // The help CTA closes this dialog and opens the feedback dialog.
        await expect(page.locator("#feedback-modal")).toBeVisible();
        await expect(page.locator("#no-recordings-modal")).toBeHidden();
        await expect(page.locator("#feedback-step-report")).toBeVisible();
    });
});

/** Entry count of the index-cache store, read straight out of IndexedDB. */
async function storedIndexCacheEntryCount(page: Page): Promise<number> {
    return page.evaluate(
        () =>
            new Promise<number>((resolve, reject) => {
                const request = indexedDB.open("dashcamigo");
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const db = request.result;
                    const count = db.transaction("indexCache").objectStore("indexCache").count();
                    count.onerror = () => reject(count.error);
                    count.onsuccess = () => {
                        resolve(count.result);
                        db.close();
                    };
                };
            }),
    );
}
