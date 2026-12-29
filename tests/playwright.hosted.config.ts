// Browser tests against the build that is deployed (tests/hosted/). The e2e suite
// builds with DASHBASE_LOCAL_FILES=1 to drive the shared editor with fixtures from
// disk, so it cannot show what a visitor reaches.

import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import e2e from "./playwright.e2e.config.js";

export default defineConfig({
    ...e2e,
    testDir: "./hosted",
    outputDir: resolve(import.meta.dirname, "test-results/hosted"),
    projects: e2e.projects?.filter((project) => project.name === "chromium"),
});
