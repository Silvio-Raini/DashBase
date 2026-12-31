import { statSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { acceptDelete, boxOf, expect, pausePlayback, presetLocalStorage, shot, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, fulfillVideo, mockApi, waitForCloudPlayback } from "./_api.js";
import {
    closePlateDialog,
    editPlate,
    enableVideoAnalysis,
    openPlateDialog,
    pointOnPlate,
    setPlateOutlines,
    waitForVideo,
} from "./_plates.js";

const REAR_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OPTIONS_WRAP = "#player-video-analysis-options-wrap";
const MENU = ".plate-menu";
const OUTLINE = ".plate-outline";
const CALLOUT = ".plate-callout:not([hidden])";
const EMPTY = { x: 300, y: 60, w: 40, h: 20 };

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
    id: "berlin",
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

const SIGN: MockReading = {
    ...BERLIN,
    id: "sign",
    number: "TEMPTIN",
    country: null,
    city: null,
    confidence: 0.42,
    box: { x: 420, y: 180, w: 180, h: 50 },
};

interface MockPlates {
    readings: MockReading[];
    patched: string[];
    deleted: string[];
    failDelete: boolean;
}

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

async function mockPlates(page: Page, readings: MockReading[] = [BERLIN, SIGN]): Promise<MockPlates> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    const state: MockPlates = {
        readings: readings.map((row) => ({ ...row })),
        patched: [],
        deleted: [],
        failDelete: false,
    };
    await page.route(/\/api\/assets\/[^/]+\/plates(\/[^?]+)?(\?.*)?$/, (route) => {
        const url = new URL(route.request().url());
        const [, , , assetId, , readingId] = url.pathname.split("/");
        const method = route.request().method();
        if (method === "GET") {
            const listed = state.readings.filter((row) => row.assetId === assetId);
            return route.fulfill({ json: { width: 640, height: 360, readings: listed } });
        }
        const reading = state.readings.find((row) => row.id === readingId && row.assetId === assetId);
        if (!reading) return route.fulfill({ status: 404, json: { error: "not_found" } });
        if (method === "PATCH") {
            const body = route.request().postDataJSON() as Partial<MockReading>;
            state.patched.push(reading.id);
            Object.assign(
                reading,
                body.corrected === false ? SIGN : { ...body, confidence: 1, corrected: true, restorable: true },
            );
            return route.fulfill({ json: { reading, key: "patched" } });
        }
        if (state.failDelete) return route.fulfill({ status: 500, json: { error: "server_error" } });
        const deleted = [reading.id, ...url.searchParams.getAll("alsoReadingIds")];
        state.deleted.push(...deleted);
        state.readings = state.readings.filter((row) => !deleted.includes(row.id));
        return route.fulfill({ json: { deleted } });
    });
    return state;
}

async function open(page: Page, lang = "en"): Promise<void> {
    await page.goto(`/${lang}/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    await waitForVideo(page, "#player");
    await pausePlayback(page);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("data-phase", "ready");
    await expect(page.locator("#player-video-analysis")).not.toHaveAttribute("hidden");
}

async function rightClick(page: Page, box: MockReading["box"]): Promise<void> {
    const { x, y } = await pointOnPlate(page, "#player", box);
    await page.mouse.click(x, y, { button: "right" });
}

async function openMenu(page: Page, reading: MockReading): Promise<Locator> {
    await rightClick(page, reading.box);
    const menu = page.locator(MENU);
    await expect(menu).toBeVisible();
    await expect(menu).toContainText(reading.number);
    return menu;
}

const isPaused = (page: Page) => page.locator("#player").evaluate((video: HTMLVideoElement) => video.paused);

/** Outlasts the player's delay before a click toggles playback. */
async function expectStillPaused(page: Page): Promise<void> {
    await page.waitForTimeout(400);
    expect(await isPaused(page)).toBe(true);
}

test("a right-click opens the menu of the plate under the pointer only while outlines show", async ({ page }) => {
    await mockPlates(page);
    await open(page);
    const menu = page.locator(MENU);
    await rightClick(page, BERLIN.box);
    await expect(menu).toHaveCount(0);

    await enableVideoAnalysis(page);
    await expect(page.locator(OUTLINE)).toHaveCount(2);
    await rightClick(page, EMPTY);
    await expect(menu).toHaveCount(0);

    await openMenu(page, BERLIN);
    await expect(page.getByRole("menu", { name: "Actions for B AB 1234" })).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(["Edit", "Delete"]);
    await expect(page.locator(`${OUTLINE}.is-marked`)).toHaveCount(1);
    await expect(page.locator(CALLOUT)).toHaveCount(0);
    await shot(page, "plate-context-menu");

    // A right-click on the other plate moves the menu there.
    await openMenu(page, SIGN);
    await expect(menu).toHaveCount(1);
    await expect(page.locator(OUTLINE).nth(1)).toHaveClass(/is-marked/);

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.locator(`${OUTLINE}.is-marked`)).toHaveCount(0);
    await expect(page.locator("#player-play")).toBeFocused();

    await openMenu(page, BERLIN);
    const outside = await pointOnPlate(page, "#player", EMPTY);
    await page.mouse.click(outside.x, outside.y);
    await expect(menu).toHaveCount(0);
    await expectStillPaused(page);

    await setPlateOutlines(page, false);
    await expect(page.locator(OUTLINE)).toHaveCount(0);
    await rightClick(page, BERLIN.box);
    await expect(menu).toHaveCount(0);
});

test("opening the menu pauses playback", async ({ page }) => {
    await mockPlates(page);
    await open(page);
    await enableVideoAnalysis(page);
    await page.locator("#player").evaluate((video: HTMLVideoElement) => {
        video.currentTime = 0;
        video.playbackRate = 0.25;
    });
    await page.locator("#player-play").click();
    await expect.poll(() => isPaused(page)).toBe(false);
    await openMenu(page, BERLIN);
    expect(await isPaused(page)).toBe(true);
});

test("Edit opens the form of that plate and keeps confidence read-only", async ({ page }) => {
    const state = await mockPlates(page);
    await open(page);
    await enableVideoAnalysis(page);
    await (await openMenu(page, SIGN)).getByRole("menuitem", { name: "Edit" }).click();
    await expect(page.locator(MENU)).toHaveCount(0);

    const dialog = page.locator("#dashbase-plate-editor");
    const row = dialog.locator('[data-reading-id="sign"]');
    await expect(dialog.locator("form")).toHaveCount(1);
    await expect(row.locator("input")).toHaveCount(3);
    const number = row.locator("#dashbase-plate-number-sign");
    await expect(number).toBeFocused();
    await expect(number).toHaveValue("TEMPTIN");
    await expect(row.locator("#dashbase-plate-city-sign")).toBeEditable();
    await expect(row.locator("#dashbase-plate-confidence-sign")).toHaveText("42%");
    await number.fill("W 12345");
    await row.locator("#dashbase-plate-country-sign").fill("at");
    await row.getByRole("button", { name: "Save plate" }).click();
    await expect(row.locator("#dashbase-plate-confidence-sign")).toHaveText("100%");
    expect(state.patched).toEqual(["sign"]);
    await closePlateDialog(page);
    await expect(page.locator("#player-play")).toBeFocused();

    await expect(page.locator(OUTLINE)).toHaveCount(2);
    await openMenu(page, { ...SIGN, number: "W 12345" });
    await page.keyboard.press("Enter");
    await row.getByRole("button", { name: "Use automatic reading" }).click();
    await expect(row.locator("#dashbase-plate-confidence-sign")).toHaveText("42%");
});

test("Delete asks first and then removes only that plate", async ({ page }) => {
    const state = await mockPlates(page);
    await open(page, "de");
    await enableVideoAnalysis(page, "de");
    const menu = await openMenu(page, SIGN);
    await expect(menu.getByRole("menuitem")).toHaveText(["Bearbeiten", "Löschen"]);
    await menu.getByRole("menuitem", { name: "Löschen" }).click();

    const confirm = page.locator("#confirm-delete");
    await expect(confirm).toContainText("Kennzeichen löschen?");
    await expect(confirm).toContainText("TEMPTIN");
    await expect(confirm.locator(".confirm-delete-cancel")).toBeFocused();
    await confirm.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).map((run) => run.finished)));
    await shot(page, "plate-context-menu-delete");
    await confirm.locator(".confirm-delete-cancel").click();
    await expect(confirm).toHaveCount(0);
    expect(state.deleted).toEqual([]);
    await expect(page.locator(OUTLINE)).toHaveCount(2);

    await openMenu(page, SIGN);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await acceptDelete(page);
    await expect(page.locator("#toast-container")).toContainText("Kennzeichen gelöscht");
    expect(state.deleted).toEqual(["sign"]);
    await expect(page.locator(OUTLINE)).toHaveCount(1);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("aria-label", "Kennzeichen 1");
    await rightClick(page, SIGN.box);
    await expect(menu).toHaveCount(0);

    await (await openMenu(page, BERLIN)).getByRole("menuitem", { name: "Löschen" }).click();
    await acceptDelete(page);
    await expect(page.locator(OUTLINE)).toHaveCount(0);
    await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("aria-label", "Kennzeichen 0");
    await expect(page.locator("#player-video-analysis")).toBeHidden();
    await expect(page.locator(OPTIONS_WRAP)).toBeHidden();
});

async function openForm(page: Page, id: string): Promise<Locator> {
    const dialog = page.locator("#dashbase-plate-editor");
    if ((await dialog.count()) === 0) await openPlateDialog(page);
    const row = dialog.locator(`[data-reading-id="${id}"]`);
    await editPlate(row);
    return row.locator("form");
}

test("the edit form deletes a plate without an outline after asking", async ({ page }) => {
    const hidden: MockReading = { ...SIGN, box: { x: 0, y: 0, w: 0, h: 0 }, corrected: true, restorable: true };
    const state = await mockPlates(page, [BERLIN, hidden]);
    await open(page);
    await enableVideoAnalysis(page);
    await expect(page.locator(OUTLINE)).toHaveCount(1);

    const dialog = page.locator("#dashbase-plate-editor");
    const confirm = page.locator("#confirm-delete");
    const form = await openForm(page, "sign");
    await expect(form.getByRole("button", { name: "Use automatic reading" })).toBeVisible();
    const remove = form.getByRole("button", { name: "Delete" });
    await form.locator("#dashbase-plate-number-sign").fill("TYPED");
    await remove.click();
    await expect(confirm).toContainText("Delete plate?");
    await expect(confirm).toContainText("TEMPTIN");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(remove).toBeFocused();
    await expect(form.locator("#dashbase-plate-number-sign")).toHaveValue("TYPED");
    expect(state.deleted).toEqual([]);
    expect(state.patched).toEqual([]);

    await remove.click();
    await acceptDelete(page);
    await expect(dialog.locator(".dashbase-plate-editor-status")).toHaveText("Plate deleted");
    expect(state.deleted).toEqual(["sign"]);
    await expect(dialog.locator(".dashbase-plate-row")).toHaveCount(1);
    await expect(dialog.locator(".dashbase-plate-jump")).toBeFocused();

    await dialog.locator(".dashbase-plate-add").click();
    await expect(dialog.locator(".dashbase-plate-form--add")).toBeVisible();
    await expect(dialog.locator(".dashbase-plate-delete")).toHaveCount(0);

    await (await openForm(page, "berlin")).getByRole("button", { name: "Delete" }).click();
    await acceptDelete(page);
    await expect(dialog.locator(".dashbase-plate-editor-empty")).toBeVisible();
    await closePlateDialog(page);
    await expect(page.locator(OUTLINE)).toHaveCount(0);
});

test.describe("failed delete", () => {
    test.use({ tolerateConsole: [/status of (500|404)/] });

    test("keeps the form and its input, and reloads a replaced plate", async ({ page }) => {
        const state = await mockPlates(page);
        state.failDelete = true;
        await open(page);
        const form = await openForm(page, "sign");
        const number = form.locator("#dashbase-plate-number-sign");
        const remove = form.getByRole("button", { name: "Delete" });
        await number.fill("TYPED");
        await remove.click();
        await acceptDelete(page);
        await expect(form.getByRole("alert")).toHaveText("Couldn't delete the plate. Try again.");
        await expect(number).toHaveValue("TYPED");
        await expect(remove).toBeFocused();

        state.failDelete = false;
        state.readings[1]!.id = "sign-again";
        await remove.click();
        await acceptDelete(page);
        const dialog = page.locator("#dashbase-plate-editor");
        await expect(dialog.locator(".dashbase-plate-editor-status")).toHaveText(
            "Couldn't delete the plate. Try again.",
        );
        await (await openForm(page, "sign-again")).getByRole("button", { name: "Delete" }).click();
        await acceptDelete(page);
        await expect.poll(() => state.deleted).toEqual(["sign-again"]);
    });

    test("keeps the plate and says so", async ({ page }) => {
        const state = await mockPlates(page);
        state.failDelete = true;
        await open(page);
        await enableVideoAnalysis(page);
        await (await openMenu(page, SIGN)).getByRole("menuitem", { name: "Delete" }).click();
        await acceptDelete(page);
        await expect(page.locator("#toast-container")).toContainText("Couldn't delete the license plate. Try again.");
        await expect(page.locator(OUTLINE)).toHaveCount(2);
        await expect(page.locator("#dashbase-plate-opener")).toHaveAttribute("aria-label", "Plates 2");
    });
});

test("the menu works in full screen and on a zoomed picture", async ({ page }) => {
    await mockPlates(page);
    await open(page);
    await enableVideoAnalysis(page);
    await page.locator("#player-fullscreen").click();
    await expect(page.locator("#player-wrap")).toHaveClass(/player-expanded/);
    const { x, y } = await pointOnPlate(page, "#player", BERLIN.box);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -240);
    await expect(page.locator('.video-tile[data-channel="front"]')).toHaveClass(/zoomed/);
    const box = await boxOf(page, `${OUTLINE} >> nth=0`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    const menu = page.locator(`#player-wrap ${MENU}`);
    await expect(menu).toContainText("B AB 1234");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.locator("#player-wrap")).toHaveClass(/player-expanded/);

    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    await expect(page.locator("#dashbase-plate-number-berlin")).toBeFocused();
});

test("deleting reaches the same plate on another open camera", async ({ page }) => {
    const state = await mockPlates(page, [BERLIN, { ...BERLIN, id: "rear-berlin", assetId: REAR_ID, box: SIGN.box }]);
    await page.route(`**/api/assets/${ASSET_ID}/channels`, (route) =>
        route.fulfill({ json: { assets: [{ id: ASSET_ID }, { id: REAR_ID }] } }),
    );
    await page.route(new RegExp(`/api/assets/${REAR_ID}(?!/plates)`), (route) => {
        const path = new URL(route.request().url()).pathname.replace(`/api/assets/${REAR_ID}`, "");
        if (path === "/content") return fulfillVideo(route, CLIP);
        if (path === "/gps") return route.fulfill({ json: { points: [] } });
        if (path !== "") return route.fulfill({ json: {} });
        return route.fulfill({
            json: {
                asset: {
                    id: REAR_ID,
                    filename: "rear.mp4",
                    contentType: "video/mp4",
                    byteSize: statSync(CLIP).size,
                    status: "ready",
                    kind: "original",
                    reviewStatus: "approved",
                    hasPoster: false,
                    hasGps: false,
                    durationSec: 3,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    channel: "rear",
                    overlay: {},
                },
            },
        });
    });
    await open(page);
    await waitForVideo(page, "#player-rear");
    await enableVideoAnalysis(page);
    const box = await boxOf(page, `.video-tile[data-channel="rear"] ${OUTLINE}`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await page.locator(MENU).getByRole("menuitem", { name: "Delete" }).click();
    await acceptDelete(page);
    await expect.poll(() => state.deleted).toEqual(["rear-berlin", "berlin"]);
    await expect(page.locator(OUTLINE)).toHaveCount(0);
});

test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    async function hold(page: Page, box: MockReading["box"]): Promise<() => Promise<unknown>> {
        const touch = await page.context().newCDPSession(page);
        const { x, y } = await pointOnPlate(page, "#player", box);
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
        return () => touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }

    async function showOutlines(page: Page): Promise<void> {
        await enableVideoAnalysis(page, "de");
        await expect(page.locator(OUTLINE)).toHaveCount(2);
    }

    test("a long press opens the menu and a tap still shows the reading", async ({ page }) => {
        const state = await mockPlates(page);
        await open(page, "de");
        const menu = page.locator(MENU);

        let release = await hold(page, SIGN.box);
        await page.waitForTimeout(800);
        await expect(menu).toHaveCount(0);
        await release();
        await showOutlines(page);

        release = await hold(page, SIGN.box);
        await expect(menu).toContainText("TEMPTIN");
        await release();
        await expectStillPaused(page);
        await expect(menu).toBeVisible();
        await expect(page.locator(CALLOUT)).toHaveCount(0);
        await expect(page.locator("#dashbase-plate-editor")).toHaveCount(0);
        const bounds = await boxOf(page, MENU);
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
        for (const item of await menu.getByRole("menuitem").all()) {
            expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
        await shot(page, "plate-context-menu-phone");

        await menu.getByRole("menuitem", { name: "Bearbeiten" }).tap();
        await expect(page.locator("#dashbase-plate-number-sign")).toHaveValue("TEMPTIN");
        await closePlateDialog(page);

        await page.locator("#player").scrollIntoViewIfNeeded();
        const berlin = await pointOnPlate(page, "#player", BERLIN.box);
        await page.touchscreen.tap(berlin.x, berlin.y);
        await expect(page.locator(CALLOUT)).toContainText("B AB 1234");

        release = await hold(page, BERLIN.box);
        await expect(menu).toContainText("B AB 1234");
        await release();
        await expect(page.locator(CALLOUT)).toHaveCount(0);
        await menu.getByRole("menuitem", { name: "Löschen" }).tap();
        await page.locator("#confirm-delete .confirm-delete-confirm").tap();
        await expect.poll(() => state.deleted).toEqual(["berlin"]);
        await expect(page.locator(OUTLINE)).toHaveCount(1);
    });

    test("the edit form offers Delete beside the other actions", async ({ page }) => {
        const state = await mockPlates(page, [BERLIN, { ...SIGN, corrected: true, restorable: true }]);
        await open(page, "de");
        const form = await openForm(page, "sign");
        for (const action of await form.getByRole("button").all()) {
            await action.scrollIntoViewIfNeeded();
            const bounds = (await action.boundingBox())!;
            expect(bounds.x).toBeGreaterThanOrEqual(0);
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
            expect(bounds.height).toBeGreaterThanOrEqual(44);
        }
        await shot(page, "plate-form-delete-phone");
        await form.getByRole("button", { name: "Löschen" }).tap();
        await page.locator("#confirm-delete .confirm-delete-confirm").tap();
        await expect.poll(() => state.deleted).toEqual(["sign"]);
        await expect(page.locator(".dashbase-plate-editor-status")).toHaveText("Kennzeichen gelöscht");
    });
});
