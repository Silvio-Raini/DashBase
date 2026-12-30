import type { Page } from "@playwright/test";
import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, CLIP, mockApi, waitForCloudPlayback } from "./_api.js";
import { editPlate, openPlateDialog } from "./_plates.js";

const NAMES = {
    en: { K: ["City of Cologne", "North Rhine-Westphalia"], M: ["City of Munich / District of Munich", "Bavaria"] },
    de: {
        K: [
            "Landkreis Amberg-Sulzbach / Landkreis Bayreuth / Landkreis Neustadt an der Waldnaab",
            "Nordrhein-Westfalen",
        ],
        M: ["Stadt München / Landkreis München", "Bayern"],
    },
};

const BASE = {
    assetId: ASSET_ID,
    country: "DE",
    confidence: 0.95,
    startSec: 0,
    endSec: 3,
    box: { x: 40, y: 140, w: 180, h: 50 },
    corrected: false,
    restorable: false,
};

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

/** Answers in the requested language and derives the region from the number, like the server. */
async function mockRegions(page: Page): Promise<string[]> {
    await mockApi(page, true, true, CLIP, { durationSec: 3 });
    const languages: string[] = [];
    let number = "K AB 1234";
    let corrected = false;
    const present = (language: string) => {
        const [regionName, parentRegion] = NAMES[language === "de" ? "de" : "en"][number.startsWith("M") ? "M" : "K"];
        return {
            ...BASE,
            id: "one",
            number,
            city: regionName,
            regionName,
            parentRegion,
            corrected,
            confidence: corrected ? 1 : BASE.confidence,
        };
    };
    const plain = { ...BASE, id: "two", number: "AB-123-C", country: "NL", city: null, startSec: 1 };
    await page.route(`**/api/assets/${ASSET_ID}/plates`, async (route) => {
        const language = (await route.request().allHeaders())["accept-language"] ?? "";
        languages.push(language);
        await route.fulfill({ json: { width: 640, height: 360, readings: [present(language), plain] } });
    });
    await page.route(`**/api/assets/${ASSET_ID}/plates/one`, async (route) => {
        number = (route.request().postDataJSON() as { number: string }).number;
        corrected = true;
        const language = (await route.request().allHeaders())["accept-language"] ?? "";
        await route.fulfill({ json: { reading: present(language), key: "one" } });
    });
    return languages;
}

async function open(page: Page, lang: string) {
    await page.goto(`/${lang}/library?assets=${ASSET_ID}`);
    await waitForCloudPlayback(page);
    return openPlateDialog(page);
}

test("the plate dialog shows region and parent region and follows a correction", async ({ page }) => {
    const languages = await mockRegions(page);
    const dialog = await open(page, "en");
    const row = dialog.locator('[data-reading-id="one"]');
    await expect(row.locator(".dashbase-plate-region")).toHaveText("RegionCity of Cologne");
    await expect(row.locator(".dashbase-plate-parent-region")).toHaveText("Parent regionNorth Rhine-Westphalia");
    await expect(row.locator(".plate-face-city")).toHaveCount(0);
    await expect(dialog.locator('[data-reading-id="two"] .dashbase-plate-origin')).toHaveCount(0);
    expect(new Set(languages)).toEqual(new Set(["en"]));

    await editPlate(row);
    await expect(row.locator("#dashbase-plate-city-one")).toHaveValue("City of Cologne");
    await row.locator("#dashbase-plate-number-one").fill("M XY 987");
    await row.getByRole("button", { name: "Save plate" }).click();
    await expect(row.locator(".dashbase-plate-region dd")).toHaveText("City of Munich / District of Munich");
    await expect(row.locator(".dashbase-plate-parent-region dd")).toHaveText("Bavaria");
});

test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("German region names fit the dialog on a phone", async ({ page }) => {
        const languages = await mockRegions(page);
        const dialog = await open(page, "de");
        const row = dialog.locator('[data-reading-id="one"]');
        await expect(row.locator(".dashbase-plate-parent-region")).toHaveText(
            "Übergeordnete RegionNordrhein-Westfalen",
        );
        expect(new Set(languages)).toEqual(new Set(["de"]));
        const body = dialog.locator(".dashbase-plate-modal-body");
        expect(await body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    });
});
