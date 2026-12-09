import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

import { readPortableArtifacts } from "../../scripts/_portable-artifacts.mjs";

const artifactDirectory = resolve("dist-portable");
const manifest = readPortableArtifacts(resolve(artifactDirectory, "manifest.json"), true);

test("settings do not offer a reset of local application data", async ({ page }, info) => {
    const artifact = manifest.files.en;
    expect(artifact, "English portable artifact exists").toBeDefined();
    const directory = info.outputPath("Карта памяти с пробелами");
    await mkdir(directory, { recursive: true });
    const target = resolve(directory, "offline viewer.html");
    await copyFile(resolve(artifactDirectory, artifact!.filename), target);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:/, (route) => route.abort());
    await page.goto(pathToFileURL(target).href);
    await expect(page.locator("html")).not.toHaveClass(/is-loading/);

    await page.locator("#settings-btn").click();
    await expect(page.locator("#settings-reset-btn")).toHaveCount(0);
    await expect(page.locator("#reset-confirm-modal")).toHaveCount(0);
    expect(errors, "opening settings has no uncaught errors").toEqual([]);
});
