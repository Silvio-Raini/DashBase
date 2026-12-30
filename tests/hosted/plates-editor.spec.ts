import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";

const BERLIN_ID = "11111111-1111-4111-8111-111111111111";
const MUNICH_ID = "22222222-2222-4222-8222-222222222222";

interface MockReading {
    id: string;
    assetId: string;
    number: string;
    country: string | null;
    city: string | null;
    confidence: number;
    startSec: number;
    endSec: number;
    box: { x: number; y: number; w: number; h: number };
    corrected: boolean;
    restorable: boolean;
}

const BERLIN: MockReading = {
    id: BERLIN_ID,
    assetId: ASSET_ID,
    number: "B AB 1234",
    country: "DE",
    city: "Berlin",
    confidence: 0.91,
    startSec: 0,
    endSec: 3,
    box: { x: 40, y: 140, w: 180, h: 50 },
    corrected: false,
    restorable: false,
};

const MUNICH: MockReading = {
    id: MUNICH_ID,
    assetId: ASSET_ID,
    number: "M XY 987",
    country: "DE",
    city: "München",
    confidence: 0.42,
    startSec: 0,
    endSec: 3,
    box: { x: 420, y: 140, w: 180, h: 50 },
    corrected: false,
    restorable: false,
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockEditablePlates(page: Page): Promise<{ readings: MockReading[] }> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    const state = { readings: [{ ...BERLIN }, { ...MUNICH }] };
    await page.route(`**/api/assets/${ASSET_ID}/plates`, async (route) => {
        const method = route.request().method();
        if (method === "GET") {
            return route.fulfill({ json: { width: 640, height: 360, readings: state.readings } });
        }
        if (method === "POST") {
            const body = route.request().postDataJSON() as {
                number: string;
                country: string | null;
                city: string | null;
                confidence: number;
            };
            const created = {
                ...BERLIN,
                id: "33333333-3333-4333-8333-333333333333",
                number: body.number,
                country: body.country,
                city: body.city,
                confidence: body.confidence,
                corrected: true,
                restorable: false,
            };
            state.readings = [...state.readings, created];
            return route.fulfill({ json: { reading: created, key: "added" } });
        }
        return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.route(`**/api/assets/${ASSET_ID}/plates/*`, async (route) => {
        if (route.request().method() !== "PATCH") {
            return route.fulfill({ status: 404, json: { error: "not_found" } });
        }
        const readingId = new URL(route.request().url()).pathname.split("/").pop();
        const body = route.request().postDataJSON() as {
            number?: string;
            country?: string | null;
            city?: string | null;
            confidence?: number;
            corrected?: boolean;
        };
        state.readings = state.readings.map((reading) => {
            if (reading.id !== readingId) return reading;
            if (body.corrected === false) return { ...reading, corrected: false, restorable: false };
            return {
                ...reading,
                number: body.number ?? reading.number,
                country: body.country === undefined ? reading.country : body.country,
                city: body.city === undefined ? reading.city : body.city,
                confidence: body.confidence ?? reading.confidence,
                corrected: true,
                restorable: true,
            };
        });
        const reading = state.readings.find((item) => item.id === readingId);
        return route.fulfill({ json: { reading, key: "patched" } });
    });
    return state;
}

async function expectReadableNavLabels(page: Page): Promise<void> {
    const nav = page.locator(".dashbase-topnav");
    await expect(nav).toBeVisible();
    const navBox = await nav.boundingBox();
    expect(navBox).not.toBeNull();
    for (const link of await nav.locator("a").all()) {
        const box = await link.boundingBox();
        if (!box || !navBox) continue;
        const visible = Math.max(0, Math.min(box.x + box.width, navBox.x + navBox.width) - Math.max(box.x, navBox.x));
        const label = (await link.textContent())?.trim() ?? "";
        expect(label.length).toBeGreaterThan(1);
        if (visible <= 1) continue;
        const whole = visible + 1 >= box.width;
        expect(whole || visible > 32, label).toBe(true);
    }
}

async function expectPhoneTapTargets(page: Page): Promise<void> {
    const editor = page.locator("#dashbase-plate-editor");
    await editor.scrollIntoViewIfNeeded();
    for (const control of await editor.locator("input, button").all()) {
        const box = await control.boundingBox();
        expect(box, (await control.getAttribute("id")) ?? "control").not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
    }
}

test("the owner corrects each stored plate in the editor", async ({ page }) => {
    const state = await mockEditablePlates(page);
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const editor = page.locator("#dashbase-plate-editor");
    await expect(editor).toBeVisible();
    await expect(editor.getByRole("heading", { name: "Plates" })).toBeVisible();
    const berlin = editor.locator(`[data-reading-id="${BERLIN_ID}"]`);
    const munich = editor.locator(`[data-reading-id="${MUNICH_ID}"]`);
    await berlin.locator(`#dashbase-plate-number-${BERLIN_ID}`).fill("B XY 9999");
    await berlin.locator(`#dashbase-plate-city-${BERLIN_ID}`).fill("Berlin");
    await berlin.locator(`#dashbase-plate-confidence-${BERLIN_ID}`).fill("100");
    await berlin.getByRole("button", { name: "Save plate" }).click();
    await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Saved");
    await expect(editor.locator(`[data-reading-id="${BERLIN_ID}"]`)).toContainText("B XY 9999");
    await expect(editor.locator(`[data-reading-id="${MUNICH_ID}"] #dashbase-plate-number-${MUNICH_ID}`)).toHaveValue(
        "M XY 987",
    );
    expect(state.readings.find((reading) => reading.id === BERLIN_ID)?.number).toBe("B XY 9999");
    expect(state.readings.find((reading) => reading.id === MUNICH_ID)?.number).toBe("M XY 987");
    await munich.locator(`#dashbase-plate-number-${MUNICH_ID}`).fill("M ZZ 222");
    await munich.getByRole("button", { name: "Save plate" }).click();
    await expect(editor.locator(`[data-reading-id="${MUNICH_ID}"]`)).toContainText("M ZZ 222");
    await expect(editor.locator(`[data-reading-id="${BERLIN_ID}"]`)).toContainText("B XY 9999");
});

test("the owner adds a missing plate by hand", async ({ page }) => {
    const state = await mockEditablePlates(page);
    await page.goto(`/de/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    const editor = page.locator("#dashbase-plate-editor");
    await expect(editor.getByRole("heading", { name: "Kennzeichen" })).toBeVisible();
    const add = editor.locator(".dashbase-plate-card--add");
    await add.locator("#dashbase-plate-number-new").fill("K AB 12");
    await add.locator("#dashbase-plate-country-new").fill("DE");
    await add.locator("#dashbase-plate-city-new").fill("Köln");
    await add.locator("#dashbase-plate-confidence-new").fill("100");
    await add.getByRole("button", { name: "Kennzeichen hinzufügen" }).click();
    await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Gespeichert");
    await expect(editor.locator('[data-reading-id="33333333-3333-4333-8333-333333333333"]')).toContainText("K AB 12");
    expect(state.readings.map((reading) => reading.number)).toContain("K AB 12");
});

test.describe("phone editor plates", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("phone plate fields stay 44px and nav labels stay readable", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await mockEditablePlates(page);
        await page.goto(`/de/library?assets=${ASSET_ID}`);
        await waitForCloudPlayback(page);
        await waitForView(page);
        await expectReadableNavLabels(page);
        await expectPhoneTapTargets(page);
        const editor = page.locator("#dashbase-plate-editor");
        await editor.locator(`#dashbase-plate-number-${BERLIN_ID}`).fill("B XY 9999");
        await editor
            .locator(`[data-reading-id="${BERLIN_ID}"]`)
            .getByRole("button", { name: "Kennzeichen speichern" })
            .click();
        await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Gespeichert");
    });
});
