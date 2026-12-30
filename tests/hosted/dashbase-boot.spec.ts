import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { highestPeak, installAudioProbe, QUIET_THEN_LOUD, toggleAutoVolume } from "../e2e/_auto-volume.js";
import { acceptDelete, expect, presetLocalStorage, test } from "../e2e/_fixtures.js";
import { ASSET_ID, mockApi, waitForView } from "./_api.js";

const EDITOR_CHUNK = /\/assets\/(?:app|editor-bridge|cloud-trip-open|export)-[^/?]+\.js$/;

/** Records every frame in which the editor layout is visible. */
async function watchEditor(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const state = { editorFrames: 0, product: "" };
        (window as unknown as { __bootWatch: typeof state }).__bootWatch = state;
        const sample = () => {
            const root = document.documentElement;
            const layout = document.querySelector("main.layout");
            if (root && layout && !root.classList.contains("is-loading")) {
                const style = getComputedStyle(layout);
                const isShown = style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
                if (isShown) state.editorFrames += 1;
            }
            if (root) state.product = root.getAttribute("data-product") ?? "";
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
}

function editorFrames(page: Page): Promise<number> {
    return page.evaluate(
        () => (window as unknown as { __bootWatch: { editorFrames: number } }).__bootWatch.editorFrames,
    );
}

function watchEditorChunks(page: Page): string[] {
    const chunks: string[] = [];
    page.on("request", (request) => {
        if (EDITOR_CHUNK.test(request.url())) chunks.push(request.url());
    });
    return chunks;
}

async function expectSharedChrome(page: Page): Promise<void> {
    const topbar = page.locator("header.topbar");
    await expect(topbar).toBeVisible();
    await expect(topbar.locator(".dc-mark")).toBeVisible();
    await expect(topbar.locator(".theme-toggle")).toBeVisible();
    await expect(topbar.locator("#lang-toggle")).toBeVisible();
    await expect(topbar.locator("#settings-btn")).toBeVisible();
}

async function expectPlayback(page: Page): Promise<void> {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { state, dom } = window.__everydashcam;
                const video = dom.player;
                return (
                    state.active !== null &&
                    video.currentSrc.includes("/api/assets/") &&
                    !video.paused &&
                    video.currentTime > 0.05
                );
            }),
        )
        .toBe(true);
}

test.use({ tolerateConsole: [/Failed to load resource: the server responded with a status of (?:401|503)/] });

test.beforeEach(async ({ page }) => {
    await presetLocalStorage(page);
});

for (const { route, isSignedIn, product, view } of [
    { route: "", isSignedIn: false, product: "dashbase-public", view: "#dashbase-public .public-page" },
    { route: "dashboard", isSignedIn: true, product: "dashbase", view: "#dashbase-platform .page" },
    { route: "library", isSignedIn: true, product: "dashbase", view: "#dashbase-platform .library-page" },
    { route: "login", isSignedIn: false, product: "dashbase", view: "#dashbase-platform form.auth" },
    { route: "dashboard", isSignedIn: false, product: "dashbase", view: "#dashbase-platform form.auth" },
]) {
    test(`/de/${route} ${isSignedIn ? "signed in" : "signed out"} boots without loading the editor`, async ({
        page,
    }) => {
        const editorChunks = watchEditorChunks(page);
        await mockApi(page, isSignedIn);
        await watchEditor(page);
        await page.goto(route ? `/de/${route}` : "/de/");
        await waitForView(page);
        await page.reload();
        await waitForView(page);
        await expect(page.locator(view)).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-product", product);
        await expect(page).toHaveTitle("DashBase");
        await expect(page.locator(".dc-mark__name")).toHaveText("DashBase");
        await expectSharedChrome(page);
        await page.waitForLoadState("networkidle");
        expect(editorChunks).toEqual([]);
        expect(await editorFrames(page)).toBe(0);
    });
}

test("the splash stays while the app downloads and ignores editor readiness", async ({ page }) => {
    await mockApi(page, false);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(/\/assets\/[^/?]+\.js$/, async (route) => {
        await gate;
        await route.continue();
    });
    try {
        await page.goto("/de/library", { waitUntil: "commit" });
        await expect(page.locator("html")).toHaveAttribute("data-product", "dashbase");
        await expect(page.locator("main.layout")).toBeAttached();
        await page.evaluate(() => dispatchEvent(new Event("dc:ready")));
        await expect(page.locator("html")).toHaveClass(/is-loading/);
        await expect(page.locator("#dc-loader")).toBeVisible();
        await expect(page.locator("main.layout")).toBeHidden();
    } finally {
        release();
    }
    await waitForView(page);
    await expect(page.locator("#dashbase-platform form.auth")).toBeVisible();
});

test("the editor opens for review and library detail only", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/de/pending");
    await waitForView(page);
    await expect(page.locator("body")).toHaveClass(/dashbase-editor/);
    await expect(page.locator("#dashbase-pending-list")).toBeVisible();

    await page.locator('.dashbase-topnav a[href="/de/library"]').click();
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
    await expect(page.locator("main.layout")).toBeHidden();

    await page.evaluate((id) => {
        history.pushState(null, "", `/de/library?assets=${id}`);
        dispatchEvent(new Event("dashbase:navigate"));
    }, ASSET_ID);
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expect(page.locator("body")).toHaveClass(/dashbase-library-detail/);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { state, dom } = window.__everydashcam;
                return state.active !== null && dom.player.currentSrc.includes("/api/assets/");
            }),
        )
        .toBe(true);
});

test("a library detail loads the editor and plays the clip", async ({ page }) => {
    const editorChunks = watchEditorChunks(page);
    await mockApi(page, true, true);
    await page.goto("/de/library");
    await waitForView(page);
    const card = page.locator("#dashbase-platform .media-thumb");
    await expect(card).toBeVisible();
    expect(editorChunks).toEqual([]);

    await card.click();
    await expect(page.locator("#dashbase-library-detail")).toBeVisible();
    await expectPlayback(page);
    await expectSharedChrome(page);
    await expect(page.locator('.dashbase-topnav a[href="/de/library"]')).toHaveAttribute("aria-current", "page");
    expect(editorChunks.some((url) => url.includes("/assets/app-"))).toBe(true);

    await page.locator('.dashbase-topnav a[href="/de/dashboard"]').click();
    await expect(page.locator("#dashbase-platform .page")).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await page.keyboard.press("?");
    await expect(page.locator("#hotkeys-modal")).toBeHidden();
    expect(await page.evaluate(() => window.__everydashcam.dom.player.paused)).toBe(true);
});

test("automatic volume levels a recording streamed from the API", async ({ page }) => {
    await installAudioProbe(page);
    await mockApi(page, true, true, path.join(QUIET_THEN_LOUD, "20260101_120000.mp4"));
    await page.goto("/de/library");
    await waitForView(page);
    await page.locator("#dashbase-platform .media-thumb").click();
    await expectPlayback(page);
    await toggleAutoVolume(page);
    await expect(page.locator("#auto-volume-status")).toBeVisible();
    // The clip peaks near -32 dBFS (0.025), so a higher peak proves both that
    // Web Audio may read the stream and that the leveler boosts it.
    await expect.poll(() => highestPeak(page)).toBeGreaterThan(0.06);
});

test("/pending loads the editor and plays the pending clip", async ({ page }) => {
    const editorChunks = watchEditorChunks(page);
    await mockApi(page, true, true);
    await page.goto("/de/dashboard");
    await waitForView(page);
    expect(editorChunks).toEqual([]);

    await page.locator('.dashbase-topnav a[href="/de/pending"]').click();
    await expect(page.locator("#dashbase-pending-list .dashbase-pending-row")).toBeVisible();
    await expectPlayback(page);
    await expectSharedChrome(page);
    await expect(page.locator('.dashbase-topnav a[href="/de/pending"]')).toHaveAttribute("aria-current", "page");
    expect(editorChunks.some((url) => url.includes("/assets/app-"))).toBe(true);
});

for (const route of ["", "dashboard"]) {
    test(`settings and account open from /de/${route} without the editor`, async ({ page }) => {
        const editorChunks = watchEditorChunks(page);
        await mockApi(page, true);
        await page.goto(route ? `/de/${route}` : "/de/");
        await waitForView(page);
        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();
        await expect(page.locator('#settings-account-body input[name="email"]')).toHaveValue("user@example.test");
        await page.locator("#settings-modal-header-close").click();
        await expect(page.locator("#settings-modal")).toBeHidden();
        await page.locator("#settings-btn").click();
        await expect(page.locator("#settings-modal")).toBeVisible();
        expect(editorChunks).toEqual([]);
    });
}

test("playlists keep one heading, app controls and a full empty state", async ({ page }) => {
    await mockApi(page, true);
    let visibility = "private";
    await page.route("**/api/collections", (route) =>
        route.fulfill({ json: { collections: [{ id: "trip", name: "Trip", visibility }] } }),
    );
    await page.route("**/api/collections/trip", (route) => {
        visibility = (route.request().postDataJSON() as { visibility: string }).visibility;
        return route.fulfill({ json: { collection: { id: "trip", name: "Trip", visibility } } });
    });
    await page.goto("/en/playlists?id=trip");
    await waitForView(page);

    const view = page.locator("#dashbase-platform .playlists-page");
    await expect(view.getByRole("heading", { level: 1 })).toHaveText("Playlists");
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Trip");
    const card = view.locator(".empty-state-card");
    await expect(card.getByRole("link")).toHaveAttribute("href", "/en/library");
    const viewBox = (await view.locator(".playlist-main").boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(Math.abs(cardBox.x + cardBox.width / 2 - (viewBox.x + viewBox.width / 2))).toBeLessThan(2);

    // A private playlist has no address to share.
    const copyLink = view.getByRole("button", { name: "Copy link" });
    await expect(copyLink).toBeHidden();
    await view.getByLabel("Visibility").selectOption("public");
    await expect(copyLink).toBeVisible();
    expect(visibility).toBe("public");
});

test("a first playlist is offered in the empty state only", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/en/playlists");
    await waitForView(page);
    const create = page.locator("#dashbase-platform").getByRole("button", { name: "New playlist" });
    await expect(create).toHaveCount(1);
    await create.click();
    await expect(page.getByRole("textbox", { name: "Playlist name" })).toBeFocused();
});

interface PlaylistServer {
    names: Record<string, string>;
    removed: string[];
    deleted: string[];
    deletedRecordings: number;
}

/** Two playlists; the first holds the clip until it is taken out. */
async function mockPlaylists(page: Page): Promise<PlaylistServer> {
    await mockApi(page, true, true);
    const server: PlaylistServer = {
        names: { alps: "Alps", trip: "Trip" },
        removed: [],
        deleted: [],
        deletedRecordings: 0,
    };
    await page.route("**/api/collections", (route) =>
        route.fulfill({
            json: {
                collections: Object.entries(server.names).map(([id, name]) => ({ id, name, visibility: "private" })),
            },
        }),
    );
    await page.route("**/api/collections/*", (route) => {
        const id = new URL(route.request().url()).pathname.split("/").pop()!;
        if (route.request().method() === "DELETE") {
            delete server.names[id];
            server.deleted.push(id);
            return route.fulfill({ json: { ok: true } });
        }
        server.names[id] = (route.request().postDataJSON() as { name: string }).name;
        return route.fulfill({ json: { collection: { id, name: server.names[id], visibility: "private" } } });
    });
    await page.route("**/api/collections/*/assets/*", (route) => {
        server.removed.push(new URL(route.request().url()).pathname);
        return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/assets?*", (route) => {
        const isFull = route.request().url().includes("collectionId=alps") && server.removed.length === 0;
        return isFull ? route.fallback() : route.fulfill({ json: { assets: [] } });
    });
    await page.route(`**/api/assets/${ASSET_ID}`, (route) => {
        if (route.request().method() === "DELETE") server.deletedRecordings += 1;
        return route.fallback();
    });
    return server;
}

test("the open playlist has its own address and remembers the view", async ({ page }) => {
    await mockPlaylists(page);
    await page.goto("/en/playlists");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .playlists-page");
    const nav = view.getByRole("navigation", { name: "Playlists" });
    await expect(page).toHaveURL(/\/en\/playlists\?id=alps$/);
    await expect(nav.getByRole("link", { name: "Alps" })).toHaveAttribute("aria-current", "page");
    await expect(view.getByText("1 Video · 0:10 total")).toBeVisible();
    await expect(view.locator(".playlist-row")).toHaveCount(1);

    await view.getByRole("button", { name: "Grid" }).click();
    await expect(view.locator(".media-card")).toHaveCount(1);
    await page.reload();
    await waitForView(page);
    await expect(view.locator(".media-card")).toHaveCount(1);
    await expect(view.getByRole("button", { name: "Grid" })).toHaveAttribute("aria-pressed", "true");

    await nav.getByRole("link", { name: "Trip" }).focus();
    await page.keyboard.press("Enter");
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Trip");
    await expect(nav.getByRole("link", { name: "Trip" })).toBeFocused();
    await page.goBack();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Alps");
});

for (const mode of ["List", "Grid"]) {
    test(`removing a video from a playlist keeps the recording (${mode})`, async ({ page }) => {
        const server = await mockPlaylists(page);
        await page.goto("/en/playlists?id=alps");
        await waitForView(page);
        const view = page.locator("#dashbase-platform .playlists-page");
        await view.getByRole("button", { name: mode, exact: true }).click();
        const remove = view.getByRole("button", { name: "Remove from playlist" });
        await remove.click();
        const dialog = page.getByRole("dialog", { name: "Remove from playlist?" });
        await expect(dialog).toContainText("clip-no-gps.mp4");
        await expect(dialog).toContainText("Alps");
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(remove).toBeFocused();
        expect(server.removed).toEqual([]);
        await remove.click();
        await acceptDelete(page);
        await expect(view.getByText("This playlist is empty")).toBeVisible();
        expect(server.removed).toEqual([`/api/collections/alps/assets/${ASSET_ID}`]);
        expect(server.deletedRecordings).toBe(0);
    });
}

test("deleting a playlist asks first and then shows another playlist or the empty state", async ({ page }) => {
    const server = await mockPlaylists(page);
    await page.goto("/en/playlists?id=alps");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .playlists-page");
    const remove = view.getByRole("button", { name: "Delete" });
    const dialog = page.getByRole("dialog", { name: "Delete Alps?" });
    await remove.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("The videos stay in the library. The share link stops working.")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Alps");
    expect(server.deleted).toEqual([]);

    await remove.click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Trip");
    await expect(view.getByRole("link", { name: "Alps" })).toHaveCount(0);
    await expect(view.getByRole("link", { name: "Trip" })).toBeVisible();
    expect(server.deleted).toEqual(["alps"]);
    expect(server.deletedRecordings).toBe(0);

    await view.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("dialog", { name: "Delete Trip?" }).getByRole("button", { name: "Delete" }).click();
    await expect(view.getByText("No playlists yet")).toBeVisible();
    await expect(view.getByRole("button", { name: "New playlist" })).toHaveCount(1);
    expect(server.deleted).toEqual(["alps", "trip"]);
    expect(server.deletedRecordings).toBe(0);
});

test("a playlist is renamed in a dialog that gives focus back", async ({ page }) => {
    await mockPlaylists(page);
    await page.goto("/en/playlists?id=alps");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .playlists-page");
    const rename = view.getByRole("button", { name: "Rename" });
    const dialog = page.getByRole("dialog", { name: "Rename playlist" });
    await rename.click();
    await expect(dialog.getByRole("textbox")).toHaveValue("Alps");
    await dialog.getByRole("button", { name: "Save" }).focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(rename).toBeFocused();
    await rename.click();
    await dialog.getByRole("textbox").fill("Dolomites");
    await page.keyboard.press("Enter");
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Dolomites");
    await expect(view.getByRole("link", { name: "Dolomites" })).toBeVisible();
});

test("a phone shows the playlists first and the open one on its own", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPlaylists(page);
    await page.goto("/en/playlists");
    await waitForView(page);
    const view = page.locator("#dashbase-platform .playlists-page");
    const nav = view.getByRole("navigation", { name: "Playlists" });
    await expect(nav).toBeVisible();
    await expect(view.getByRole("heading", { level: 2 })).toHaveCount(0);
    await nav.getByRole("link", { name: "Alps" }).click();
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("Alps");
    await expect(nav).toBeHidden();
    await view.getByRole("link", { name: "All playlists" }).click();
    await expect(nav).toBeVisible();
});

test("playlist choices in the library detail are checkboxes", async ({ page }) => {
    await mockApi(page, true, true);
    await page.route("**/api/collections", (route) =>
        route.fulfill({ json: { collections: [{ id: "trip", name: "Trip", visibility: "private" }] } }),
    );
    await page.goto(`/en/library?assets=${ASSET_ID}`);
    await waitForView(page);
    const choice = page.locator("#dashbase-library-detail").getByRole("checkbox", { name: "Trip" });
    await expect(choice).toBeVisible();
    const box = (await choice.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(20);
    expect(box.height).toBeLessThanOrEqual(20);
    await choice.check();
    await expect(choice).toBeChecked();
});

for (const route of ["login", "dashboard", "s/token"]) {
    test(`a signed-out visitor sees no product links on ${route}`, async ({ page }) => {
        await mockApi(page, false);
        await page.route("**/api/public/shares/token", (route) => route.fulfill({ json: { passwordRequired: true } }));
        await page.goto(`/en/${route}`);
        await waitForView(page);
        await expect(page.locator("#dashbase-platform .auth")).toBeVisible();
        await expect(page.locator(".dashbase-topnav")).toHaveCount(0);
        await expect(page.locator(".dc-mark")).toHaveAttribute("href", "/en/");
    });
}

test("the product links follow signing in and out", async ({ page }) => {
    let isSignedIn = false;
    await mockApi(page, true);
    await page.route("**/api/me", (route) =>
        isSignedIn ? route.fallback() : route.fulfill({ status: 401, json: {} }),
    );
    await page.route("**/api/auth/*", (route) => {
        isSignedIn = route.request().url().endsWith("/login");
        return route.fulfill({ json: {} });
    });
    await page.route("**/api/public/shares/token", (route) => route.fulfill({ json: { passwordRequired: true } }));
    await page.goto("/en/login");
    await waitForView(page);
    await page.getByLabel("Email").fill("user@example.test");
    await page.getByLabel("Password").fill("password");
    await page.keyboard.press("Enter");
    const links = page.locator(".dashbase-topnav");
    await expect(links).toBeVisible();

    await page.evaluate(() => {
        history.pushState(null, "", "/en/s/token");
        dispatchEvent(new Event("dashbase:navigate"));
    });
    await expect(page.locator("#dashbase-platform .auth")).toBeVisible();
    await expect(links).toBeVisible();

    await page.locator("#settings-btn").click();
    await page.locator("#settings-account-body").getByRole("button", { name: "Sign out" }).click();
    await expect(page.locator("#dashbase-platform form.auth")).toBeVisible();
    await expect(links).toHaveCount(0);
});

test("a protected share explains a wrong password and opens with the right one", async ({ page }) => {
    await mockApi(page, false);
    let isUnlocked = false;
    let isApiDown = false;
    await page.route("**/api/public/shares/token", (route) =>
        route.fulfill({
            json: isUnlocked ? { share: { allowDownload: false, assets: [] } } : { passwordRequired: true },
        }),
    );
    await page.route("**/api/public/shares/token/unlock", (route) => {
        if (isApiDown) return route.fulfill({ status: 503, body: "" });
        isUnlocked = (route.request().postDataJSON() as { password: string }).password === "right";
        return isUnlocked
            ? route.fulfill({ json: { ok: true } })
            : route.fulfill({ status: 401, json: { error: "invalid_credentials" } });
    });
    await page.goto("/en/s/token");
    await waitForView(page);
    const share = page.locator("#dashbase-platform .auth");
    const password = share.getByLabel("Password");
    const alert = share.getByRole("alert");
    await expect(alert).toBeHidden();

    await password.fill("wrong");
    await share.getByRole("button", { name: "Unlock" }).click();
    await expect(alert).toHaveText("Wrong password. Check it and try again.");
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute("aria-invalid", "true");

    isApiDown = true;
    await password.press("Enter");
    await expect(alert).toHaveText("Couldn't reach the server. Try again in a moment.");
    await expect(password).not.toHaveAttribute("aria-invalid");

    isApiDown = false;
    await password.fill("right");
    await password.press("Enter");
    await expect(password).toHaveCount(0);
    await expect(share.getByText("not copy protection")).toBeVisible();
});

test("the overview shows one uploaded video and storage in gigabytes", async ({ page }) => {
    await mockApi(page, true);
    await page.route("**/api/me/summary", (route) =>
        route.fulfill({
            json: {
                videos: 1,
                bytes: 2.8 * 1024 ** 2,
                trips: 1,
                favorites: 0,
                recent: [],
                uploaded: 1,
                pending: 0,
                processing: 0,
                failed: 0,
                durationSec: 10,
                averageDurationSec: 10,
                distanceM: null,
                withGps: 0,
                playlists: 0,
            },
        }),
    );
    await page.goto("/en/dashboard");
    await waitForView(page);
    await expect(page.locator('#dashbase-platform [data-stat="uploaded"] .stat-value')).toHaveText("1");
    await expect(page.locator('#dashbase-platform [data-stat="storage"]')).toContainText("GB");
    await expect(page.locator("#dashbase-platform .workspace-head")).not.toContainText("1 Trip");
    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator('#dashbase-platform [data-stat="uploaded"] .stat-label')).toHaveText(
        "Hochgeladene Videos",
    );
    await expect(page.locator('#dashbase-platform [data-stat="storage"] .stat-value')).toContainText("GB");
    await expect(page.locator("#dashbase-platform .workspace-head")).not.toContainText("1 Fahrt");
});

test.describe("on a phone in the light theme", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "light" });

    test("library cards have full touch targets and light text on the picture", async ({ page }) => {
        await mockApi(page, true, true);
        await page.goto("/en/library");
        await waitForView(page);
        const card = page.locator("#dashbase-platform .media-card");
        await expect(card.locator("h3")).toHaveCSS("color", "rgb(255, 255, 255)");
        const cardBox = (await card.boundingBox())!;
        for (const action of await page.locator("#dashbase-platform .icon-action").all()) {
            const box = (await action.boundingBox())!;
            expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
        }
        const actions = (await card.locator(".media-actions").boundingBox())!;
        const title = (await card.locator("h3").boundingBox())!;
        expect(actions.x).toBeGreaterThan(cardBox.x);
        expect(actions.y + actions.height).toBeLessThan(title.y);
    });
});

test("theme and language stay on the DashBase shell", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/de/dashboard");
    await waitForView(page);
    await page.locator('.theme-toggle-btn[data-theme="light"]').click();
    await expect(page.locator("html")).toHaveClass(/dc-light/);
    await page.locator("#lang-toggle").click();
    await page.locator('#lang-menu button[data-lang="en"]').click();
    await expect(page).toHaveURL(/\/en\/dashboard$/);
    await waitForView(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("the mobile trips toggle shows only on the editor surface", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, true);
    await page.goto("/de/dashboard");
    await waitForView(page);
    await expect(page.locator("#topbar-burger")).toBeHidden();
    const topbar = await page.locator("header.topbar").boundingBox();
    const platform = await page.locator("#dashbase-platform").boundingBox();
    expect(topbar!.y + topbar!.height, "header meets the page").toBeCloseTo(platform!.y, 0);
    await page.evaluate(() => {
        history.pushState(null, "", "/de/pending");
        dispatchEvent(new Event("dashbase:navigate"));
    });
    await expect(page.locator("#dashbase-pending-list")).toBeAttached();
    await expect(page.locator(".dashbase-pending-empty")).toBeVisible();
    await expect(page.locator("#topbar-burger")).toBeHidden();
});

test("notes backup works before and after the editor loads", async ({ page }) => {
    const editorChunks = watchEditorChunks(page);
    await mockApi(page, true);
    await page.goto("/de/dashboard");
    await waitForView(page);
    await page.locator("#settings-btn").click();
    await expect(page.locator("#settings-modal")).toBeVisible();
    const backup = {
        app: "everydashcam",
        format: "annotations",
        version: 3,
        annotations: [
            {
                id: "note-1",
                updatedAt: 100,
                deleted: false,
                kind: "tripMeta",
                anchor: { fileIdentityKey: "key-1", startUtc: 1_700_000_000_000 },
                name: "Saved trip",
            },
        ],
    };
    await page.locator("#settings-notes-import-input").setInputFiles({
        name: "notes.everydashcam",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(page.locator("#toast-container")).not.toBeEmpty();
    await expect(page.locator("#settings-notes-import-btn")).toBeEnabled();

    const exportNotes = async (): Promise<unknown> => {
        const [download] = await Promise.all([
            page.waitForEvent("download"),
            page.locator("#settings-notes-export-btn").click(),
        ]);
        return JSON.parse(readFileSync(await download.path(), "utf8"));
    };
    await page.reload();
    await waitForView(page);
    await page.locator("#settings-btn").click();
    expect(await exportNotes()).toMatchObject({ annotations: [{ name: "Saved trip" }] });
    expect(editorChunks).toEqual([]);

    await page.locator("#settings-modal-header-close").click();
    await page.locator('.dashbase-topnav a[href="/de/pending"]').click();
    await expect(page.locator("#dashbase-pending-list")).toBeVisible();
    await page.locator("#settings-btn").click();
    expect(await exportNotes()).toMatchObject({ annotations: [{ name: "Saved trip" }] });
});

test("an old hash address opens the matching path", async ({ page }) => {
    await mockApi(page, true);
    await page.goto("/de/#/library");
    await waitForView(page);
    await expect(page).toHaveURL(/\/de\/library$/);
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
    await page.reload();
    await waitForView(page);
    await expect(page.locator("#dashbase-platform .library-page")).toBeVisible();
});

test("a public video page loads from its path and survives reload", async ({ page }) => {
    await mockApi(page, false);
    await page.route(`**/api/public/videos/${ASSET_ID}`, (route) =>
        route.fulfill({
            json: {
                video: {
                    id: ASSET_ID,
                    title: "Clip",
                    description: "",
                    filename: "clip-no-gps.mp4",
                    durationSec: 10,
                    recordedAt: "2026-01-01T10:00:00.000Z",
                    hasPoster: false,
                    visibility: "public",
                },
            },
        }),
    );
    await page.route(`**/api/public/videos/${ASSET_ID}/content`, (route) => route.fulfill({ status: 204, body: "" }));
    await page.goto(`/de/v/${ASSET_ID}`);
    await waitForView(page);
    await expect(page.locator("#dashbase-public .public-player")).toBeVisible();
    await expect(page.locator("#dashbase-public h1")).toHaveText("Clip");
    await page.reload();
    await waitForView(page);
    await expect(page).toHaveURL(new RegExp(`/de/v/${ASSET_ID}$`));
    await expect(page.locator("#dashbase-public .public-player")).toBeVisible();
});
