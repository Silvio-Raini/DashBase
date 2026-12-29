import { expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

const LOCAL_ENTRY =
    '#folder-input, #file-input, #landing, #sidebar-cta, #recent-folders, #drop-overlay, #notes-storage-modal, a[href*="/downloads/portable"]';

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of 401/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

for (const locale of ["en", "de"]) {
    for (const route of ["", "local"]) {
        test(`/${locale}/${route} opens the gallery without a way to open local files`, async ({ page }) => {
            await mockApi(page, false);
            await page.goto(route ? `/${locale}/${route}` : `/${locale}/`);
            await waitForView(page);
            await expect(page.locator("#dashbase-public .public-page")).toBeVisible();
            await expect(page.locator("html")).toHaveAttribute("data-product", "dashbase-public");
            await expect(page.locator("main.layout")).toBeHidden();
            await expect(page.locator(LOCAL_ENTRY)).toHaveCount(0);
            // Language links keep the visitor's own hash.
            if (!route) await expect(page.locator('a[href*="/local"]')).toHaveCount(0);
        });
    }
}

for (const route of ["pending", `library?assets=${ASSET_ID}`]) {
    test(`a file dropped on ${route} does not reach the editor`, async ({ page }) => {
        await mockApi(page, true, true);
        await page.goto(`/en/${route}`);
        await waitForView(page);
        const loadedTrips = () => page.evaluate(() => window.__everydashcam.state.trips.length);
        await expect.poll(loadedTrips).toBe(1);

        const isHandled = await page.evaluate(() => {
            const data = new DataTransfer();
            data.items.add(new File(["x"], "20260101_100000_F.mp4", { type: "video/mp4" }));
            const target = document.querySelector("main.layout")!;
            return ["dragenter", "dragover", "drop"].map(
                (type) =>
                    !target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data })),
            );
        });
        expect(isHandled).toEqual([false, false, false]);
        await expect(page.locator("#ingest-overlay")).toBeHidden();
        expect(await loadedTrips()).toBe(1);
        await expect(page.locator(LOCAL_ENTRY)).toHaveCount(0);
    });
}
