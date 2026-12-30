import type { Locator, Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForCloudPlayback, waitForView } from "./_api.js";
import { pointOnPlate, waitForVideo } from "./_plates.js";

const BERLIN_ID = "11111111-1111-4111-8111-111111111111";
const MUNICH_ID = "22222222-2222-4222-8222-222222222222";
const ADDED_ID = "33333333-3333-4333-8333-333333333333";
const UNCERTAIN_EN = "This number is not surely readable.";
const UNCERTAIN_DE = "Diese Nummer ist nicht sicher lesbar.";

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

/** Mirrors the server rule: every saved correction or added reading is sure. */
async function mockEditablePlates(page: Page): Promise<{ readings: MockReading[]; sent: Record<string, unknown>[] }> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    const automatic = [BERLIN, MUNICH];
    const state = { readings: automatic.map((reading) => ({ ...reading })), sent: [] as Record<string, unknown>[] };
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
            };
            state.sent.push(body);
            const created = {
                ...BERLIN,
                id: ADDED_ID,
                number: body.number,
                country: body.country,
                city: body.city,
                confidence: 1,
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
            corrected?: boolean;
        };
        state.sent.push(body);
        state.readings = state.readings.map((reading) => {
            if (reading.id !== readingId) return reading;
            if (body.corrected === false) return { ...(automatic.find((item) => item.id === readingId) ?? reading) };
            return {
                ...reading,
                number: body.number ?? reading.number,
                country: body.country === undefined ? reading.country : body.country,
                city: body.city === undefined ? reading.city : body.city,
                confidence: 1,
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

async function expectReadOnlyConfidence(card: Locator, id: string, label: string, value: string): Promise<void> {
    const confidence = card.locator(`#dashbase-plate-confidence-${id}`);
    await expect(card.getByText(label, { exact: true })).toBeVisible();
    await expect(confidence).toBeVisible();
    await expect(confidence).toHaveText(value);
    expect(
        await confidence.evaluate(
            (node) =>
                node instanceof HTMLElement && !node.isContentEditable && !node.matches("input, textarea, select"),
        ),
    ).toBe(true);
    await expect(card.locator("input")).toHaveCount(3);
    for (const field of ["number", "country", "city"]) {
        await expect(card.locator(`#dashbase-plate-${field}-${id}`)).toBeEditable();
    }
}

function expectNoConfidenceSent(sent: Record<string, unknown>[]): void {
    expect(sent.length).toBeGreaterThan(0);
    for (const body of sent) expect(body).not.toHaveProperty("confidence");
}

async function showCallout(page: Page, reading: MockReading, how: "hover" | "tap"): Promise<Locator> {
    const callout = page.locator(".plate-callout:not([hidden])");
    await waitForVideo(page, "#player");
    await page.locator("#player").evaluate((video) => video.scrollIntoView({ block: "center" }));
    const point = await pointOnPlate(page, "#player", reading.box);
    if (how === "tap") {
        // Outlast the browser's double-tap window, which would open full screen.
        await page.waitForTimeout(700);
        await page.touchscreen.tap(point.x, point.y);
    } else {
        await page.mouse.move(point.x, point.y);
    }
    await expect(callout).toBeVisible();
    return callout;
}

/** Runs an action that reloads both the hover layer and the editor, and waits for both. */
async function afterPlatesReload(page: Page, action: () => Promise<unknown>): Promise<void> {
    let loaded = 0;
    const both = page.waitForResponse(
        (response) => {
            if (response.request().method() !== "GET" || !response.url().endsWith(`/api/assets/${ASSET_ID}/plates`)) {
                return false;
            }
            loaded += 1;
            return loaded === 2;
        },
        { timeout: 15_000 },
    );
    await action();
    await (await both).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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
    await expectReadOnlyConfidence(berlin, BERLIN_ID, "Read confidence", "91");
    await berlin.locator(`#dashbase-plate-number-${BERLIN_ID}`).fill("B XY 9999");
    await berlin.locator(`#dashbase-plate-city-${BERLIN_ID}`).fill("Berlin");
    await berlin.getByRole("button", { name: "Save plate" }).click();
    await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Saved");
    await expect(editor.locator(`[data-reading-id="${BERLIN_ID}"]`)).toContainText("B XY 9999");
    await expect(editor.locator(`[data-reading-id="${MUNICH_ID}"] #dashbase-plate-number-${MUNICH_ID}`)).toHaveValue(
        "M XY 987",
    );
    await expectReadOnlyConfidence(berlin, BERLIN_ID, "Read confidence", "100");
    await expectReadOnlyConfidence(munich, MUNICH_ID, "Read confidence", "42");
    expect(state.readings.find((reading) => reading.id === BERLIN_ID)?.number).toBe("B XY 9999");
    expect(state.readings.find((reading) => reading.id === MUNICH_ID)?.number).toBe("M XY 987");
    await munich.locator(`#dashbase-plate-number-${MUNICH_ID}`).fill("M ZZ 222");
    await munich.getByRole("button", { name: "Save plate" }).click();
    await expect(editor.locator(`[data-reading-id="${MUNICH_ID}"]`)).toContainText("M ZZ 222");
    await expect(editor.locator(`[data-reading-id="${BERLIN_ID}"]`)).toContainText("B XY 9999");
    expectNoConfidenceSent(state.sent);
});

test("a correction clears the uncertain hint and restoring brings it back", async ({ page }) => {
    await mockEditablePlates(page);
    await afterPlatesReload(page, () => page.goto(`/en/library?assets=${ASSET_ID}`));
    await waitForCloudPlayback(page);
    const munich = page.locator(`#dashbase-plate-editor [data-reading-id="${MUNICH_ID}"]`);
    const callout = await showCallout(page, MUNICH, "hover");
    await expect(callout).toContainText(UNCERTAIN_EN);

    await munich.locator(`#dashbase-plate-city-${MUNICH_ID}`).fill("Augsburg");
    await afterPlatesReload(page, () => munich.getByRole("button", { name: "Save plate" }).click());
    await expectReadOnlyConfidence(munich, MUNICH_ID, "Read confidence", "100");
    await showCallout(page, MUNICH, "hover");
    await expect(callout).toContainText("Augsburg");
    await expect(callout).not.toContainText(UNCERTAIN_EN);

    await afterPlatesReload(page, () => munich.getByRole("button", { name: "Use automatic reading" }).click());
    await expectReadOnlyConfidence(munich, MUNICH_ID, "Read confidence", "42");
    await expect(munich.locator(`#dashbase-plate-city-${MUNICH_ID}`)).toHaveValue("München");
    await showCallout(page, MUNICH, "hover");
    await expect(callout).toContainText("München");
    await expect(callout).toContainText(UNCERTAIN_EN);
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
    await expect(add.locator("input")).toHaveCount(3);
    await add.getByRole("button", { name: "Kennzeichen hinzufügen" }).click();
    await expect(editor.locator(".dashbase-plate-editor-status")).toHaveText("Gespeichert");
    const added = editor.locator(`[data-reading-id="${ADDED_ID}"]`);
    await expect(added).toContainText("K AB 12");
    await expectReadOnlyConfidence(added, ADDED_ID, "Lesesicherheit", "100");
    expect(state.readings.map((reading) => reading.number)).toContain("K AB 12");
    expectNoConfidenceSent(state.sent);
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

    test("a phone correction clears the uncertain hint until the reading is restored", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const state = await mockEditablePlates(page);
        await afterPlatesReload(page, () => page.goto(`/de/library?assets=${ASSET_ID}`));
        await waitForCloudPlayback(page);
        const munich = page.locator(`#dashbase-plate-editor [data-reading-id="${MUNICH_ID}"]`);
        await expectReadOnlyConfidence(munich, MUNICH_ID, "Lesesicherheit", "42");
        const callout = await showCallout(page, MUNICH, "tap");
        await expect(callout).toContainText(UNCERTAIN_DE);

        await munich.locator(`#dashbase-plate-number-${MUNICH_ID}`).fill("M ZZ 222");
        await afterPlatesReload(page, () => munich.getByRole("button", { name: "Kennzeichen speichern" }).click());
        await expectReadOnlyConfidence(munich, MUNICH_ID, "Lesesicherheit", "100");
        await showCallout(page, MUNICH, "tap");
        await expect(callout).toContainText("M ZZ 222");
        await expect(callout).not.toContainText(UNCERTAIN_DE);

        await afterPlatesReload(page, () =>
            munich.getByRole("button", { name: "Automatische Lesung verwenden" }).click(),
        );
        await expectReadOnlyConfidence(munich, MUNICH_ID, "Lesesicherheit", "42");
        await showCallout(page, MUNICH, "tap");
        await expect(callout).toContainText("M XY 987");
        await expect(callout).toContainText(UNCERTAIN_DE);
        expectNoConfidenceSent(state.sent);
    });
});
