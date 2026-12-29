// Layout-instability regressions at the async seams that analytics sees:
// startup hydration, the first folder ingest, a late-loading lightbox image and
// the pointer-driven chart tooltip. The raw score intentionally includes shifts
// with recent input; a fast CI ingest can finish inside CLS's 500ms input
// exclusion while the same folder on a real SD card does not.

import type { Page } from "@playwright/test";

import {
    DESKTOP,
    MOBILE,
    SAMPLE_70MAI,
    expect,
    gotoApp,
    loadTrip,
    mockDirectoryPicker,
    persistentTest as test,
    presetLocalStorage,
    reloadApp,
} from "./_fixtures.js";

interface LayoutShiftRecord {
    value: number;
    hadRecentInput: boolean;
    sources: string[];
}

interface LayoutShiftReport {
    supported: boolean;
    records: LayoutShiftRecord[];
}

async function installLayoutShiftObserver(page: Page): Promise<void> {
    await page.addInitScript(() => {
        interface ShiftEntry extends PerformanceEntry {
            value: number;
            hadRecentInput: boolean;
            sources?: Array<{ node?: Node | null }>;
        }

        interface ShiftWindow extends Window {
            __layoutShiftObserver?: PerformanceObserver;
            __layoutShiftRecords: LayoutShiftRecord[];
            __layoutShiftSupported: boolean;
        }

        const shiftWindow = window as unknown as ShiftWindow;
        shiftWindow.__layoutShiftRecords = [];
        shiftWindow.__layoutShiftSupported = PerformanceObserver.supportedEntryTypes.includes("layout-shift");
        if (!shiftWindow.__layoutShiftSupported) return;

        const labelFor = (node: Node | null | undefined): string => {
            if (!(node instanceof Element)) return node?.nodeName.toLowerCase() ?? "unknown";
            if (node.id) return `#${node.id}`;
            const classes = [...node.classList].slice(0, 2).join(".");
            return `${node.tagName.toLowerCase()}${classes ? `.${classes}` : ""}`;
        };
        const observer = new PerformanceObserver((list) => {
            for (const rawEntry of list.getEntries()) {
                const entry = rawEntry as ShiftEntry;
                shiftWindow.__layoutShiftRecords.push({
                    value: entry.value,
                    hadRecentInput: entry.hadRecentInput,
                    sources: (entry.sources ?? []).map((source) => labelFor(source.node)),
                });
            }
        });
        observer.observe({ type: "layout-shift", buffered: true });
        shiftWindow.__layoutShiftObserver = observer;
    });
}

async function readLayoutShiftReport(page: Page): Promise<LayoutShiftReport> {
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
    });
    return page.evaluate(() => {
        const shiftWindow = window as Window & {
            __layoutShiftRecords?: LayoutShiftRecord[];
            __layoutShiftSupported?: boolean;
        };
        return {
            supported: shiftWindow.__layoutShiftSupported ?? false,
            records: shiftWindow.__layoutShiftRecords ?? [],
        };
    });
}

function rawLayoutShiftScore(report: LayoutShiftReport): number {
    return report.records.reduce((total, record) => total + record.value, 0);
}

/** Drops the shifts recorded so far so the next report covers only the step under test. */
async function resetLayoutShiftRecords(page: Page): Promise<void> {
    await page.evaluate(() => {
        const shiftWindow = window as Window & {
            __layoutShiftObserver?: PerformanceObserver;
            __layoutShiftRecords?: LayoutShiftRecord[];
        };
        shiftWindow.__layoutShiftObserver?.takeRecords();
        shiftWindow.__layoutShiftRecords = [];
    });
}

test.describe("layout stability", () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize(DESKTOP);
        await presetLocalStorage(page);
    });

    test("keeps the topbar and final app grid fixed as async UI appears", async ({ page }) => {
        await installLayoutShiftObserver(page);
        await gotoApp(page, "en");
        await expect(page.locator("#landing")).toBeVisible();

        const settings = page.locator("#settings-btn");
        await expect(page.locator("#whats-new-btn, #feedback-btn")).toHaveCount(0);
        expect(await settings.boundingBox(), "settings button has initial geometry").not.toBeNull();

        await page.locator("#folder-input").setInputFiles(SAMPLE_70MAI);
        await expect(page.locator("li.trip:not(.unindexed-note)").first()).toBeVisible({ timeout: 30_000 });
        await expect(page.locator("#landing"), "the FLIP transition settles and detaches the landing").toHaveCount(0);

        const report = await readLayoutShiftReport(page);
        expect(report.supported, "Chromium exposes layout-shift performance entries").toBe(true);
        expect(rawLayoutShiftScore(report), `raw layout shifts: ${JSON.stringify(report.records)}`).toBeLessThanOrEqual(
            0.02,
        );
    });

    test("settles remembered-folder geometry before the splash reveals the landing", async ({ page }) => {
        await mockDirectoryPicker(page, [{ label: "MOCKCARD", dir: SAMPLE_70MAI }]);
        await gotoApp(page, "en");
        await page.locator("#landing-cta").click();
        await expect(page.locator("li.trip:not(.unindexed-note)").first()).toBeVisible({ timeout: 30_000 });
        await page.locator("#folder-sources .folder-source__remember").click();
        await expect(page.locator("#folder-sources .folder-source__state")).toBeVisible();

        await installLayoutShiftObserver(page);
        await page.addInitScript(() => {
            const readyWindow = window as Window & {
                __recentFoldersAtReady?: { hidden: boolean | null; count: number };
            };
            addEventListener(
                "dc:ready",
                () => {
                    const recent = document.getElementById("recent-folders");
                    readyWindow.__recentFoldersAtReady = {
                        hidden: recent instanceof HTMLElement ? recent.hasAttribute("hidden") : null,
                        count: document.querySelectorAll("#recent-folders-list .recent-folder-chip").length,
                    };
                },
                { once: true },
            );
        });

        await reloadApp(page);
        await expect(page.locator("#recent-folders")).toBeVisible();
        await expect(page.locator("#recent-folders-list .recent-folder-chip")).toHaveCount(1);
        const readySnapshot = await page.evaluate(
            () =>
                (
                    window as Window & {
                        __recentFoldersAtReady?: { hidden: boolean | null; count: number };
                    }
                ).__recentFoldersAtReady,
        );
        expect(readySnapshot, "dc:ready is dispatched after recent folders render").toEqual({
            hidden: false,
            count: 1,
        });

        const report = await readLayoutShiftReport(page);
        expect(report.supported, "Chromium exposes layout-shift performance entries").toBe(true);
        expect(rawLayoutShiftScore(report), `raw layout shifts: ${JSON.stringify(report.records)}`).toBeLessThanOrEqual(
            0.02,
        );
    });

    test("moves the chart tooltip with the cursor without layout shifts", async ({ page }) => {
        await installLayoutShiftObserver(page);
        await gotoApp(page, "en");
        await loadTrip(page);

        const chart = page.locator("#player-chart-canvas");
        await expect(chart).toBeVisible();
        const chartBox = await chart.boundingBox();
        expect(chartBox, "the chart has hover geometry").not.toBeNull();
        const hoverY = chartBox!.y + chartBox!.height / 2;
        await page.mouse.move(chartBox!.x + chartBox!.width * 0.2, hoverY);
        const tooltip = page.locator(".ez-chart-tooltip");
        await expect(tooltip).toHaveCSS("opacity", "1");
        const tooltipBefore = await tooltip.boundingBox();
        expect(tooltipBefore, "the tooltip has initial geometry").not.toBeNull();

        // Pointer movement is not recent input for CLS, so every tooltip move
        // that changes layout position counts against the page.
        await resetLayoutShiftRecords(page);
        await page.mouse.move(chartBox!.x + chartBox!.width * 0.6, hoverY, { steps: 12 });
        await expect
            .poll(async () => (await tooltip.boundingBox())?.x ?? 0, { message: "the tooltip follows the cursor" })
            .toBeGreaterThan(tooltipBefore!.x + chartBox!.width * 0.3);

        const report = await readLayoutShiftReport(page);
        expect(report.supported, "Chromium exposes layout-shift performance entries").toBe(true);
        expect(rawLayoutShiftScore(report), `raw layout shifts: ${JSON.stringify(report.records)}`).toBeLessThanOrEqual(
            0.001,
        );
    });
});

test.describe("mobile layout stability", () => {
    test.use({ viewport: MOBILE, hasTouch: true, isMobile: true });

    test("keeps the shell stable on startup", async ({ page }) => {
        await presetLocalStorage(page);
        await installLayoutShiftObserver(page);
        await gotoApp(page, "en");
        await expect(page.locator("#landing")).toBeVisible();
        await expect(page.locator("#dc-loader")).toHaveCount(0);
        const startupReport = await readLayoutShiftReport(page);
        expect(
            rawLayoutShiftScore(startupReport),
            `mobile startup layout shifts: ${JSON.stringify(startupReport.records)}`,
        ).toBeLessThanOrEqual(0.02);
        // The compact mark can leave settings and theme in the bar at phone
        // width. They stay reachable there, or through the overflow menu.
        await expect
            .poll(async () => {
                if (await page.locator("#topbar-overflow").isVisible()) return true;
                return (
                    (await page.locator("#settings-btn").isVisible()) &&
                    (await page.locator(".theme-toggle").isVisible())
                );
            }, "secondary actions remain reachable on the mobile bar")
            .toBe(true);
        await expect(page.locator("#feedback-btn, #whats-new-btn")).toHaveCount(0);
    });
});
