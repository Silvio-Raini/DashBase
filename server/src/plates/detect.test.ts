import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertReadablePlateModel, plateModelPath } from "./detect.js";

const roots: string[] = [];
const previousStatic = process.env.DASHBASE_STATIC_DIR;
const previousModel = process.env.DASHBASE_PLATE_MODEL;

afterEach(() => {
    restoreEnv("DASHBASE_STATIC_DIR", previousStatic);
    restoreEnv("DASHBASE_PLATE_MODEL", previousModel);
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("production plate model", () => {
    it("loads the hashed model the production build keeps", () => {
        const source = resolve("../public/models/plate/yolo26n-plate-640-fp16.onnx");
        const bytes = readFileSync(source);
        const hash = createHash("sha256").update(bytes).digest("hex");
        const staticDir = productionLayout(`yolo26n-plate-640-fp16.${hash}.onnx`, bytes);
        process.env.DASHBASE_STATIC_DIR = staticDir;
        delete process.env.DASHBASE_PLATE_MODEL;
        expect(plateModelPath()).toBe(join(staticDir, "models/plate", `yolo26n-plate-640-fp16.${hash}.onnx`));
        expect(assertReadablePlateModel()).toBe(plateModelPath());
    });

    it("fails when the production layout has no readable plate model", () => {
        const staticDir = productionLayout(null, null);
        process.env.DASHBASE_STATIC_DIR = staticDir;
        delete process.env.DASHBASE_PLATE_MODEL;
        expect(plateModelPath()).toBeNull();
        expect(() => assertReadablePlateModel()).toThrow("plate model missing");
    });
});

function productionLayout(name: string | null, bytes: Buffer | null): string {
    const root = mkdtempSync(join(tmpdir(), "dashbase-plate-model-"));
    roots.push(root);
    mkdirSync(join(root, "models/plate"), { recursive: true });
    if (name && bytes) writeFileSync(join(root, "models/plate", name), bytes);
    return root;
}

function restoreEnv(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}
