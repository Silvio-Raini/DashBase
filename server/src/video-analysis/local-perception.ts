import { decodeRoadUsers, decodeSigns, ROAD_INPUT, SIGN_INPUT } from "./detect.js";
import { padded, resample, turnedLeft, wholeOf } from "./image.js";
import { outputOf, runModel } from "./models.js";
import type { Perception } from "./perception.js";
import { LIGHT_STATES } from "./types.js";
import { refinedType } from "./vehicle-type.js";
import { meanView } from "./vehicle-view.js";

// Fixed by the export scripts in scripts/.
const LANE_INPUT = { width: 640, height: 360 };
const LIGHT_SIDE = 224;
const VEHICLE_SIDE = 160;
const VEHICLE_PADDING = 0.05;
/** The light model knows lying signals; upright ones are turned. */
const UPRIGHT = 1.3;
const MIN_LIGHT_PROB = 0.8;
/** Smaller lights, in pixels of their longer side, show no readable lamp. */
const MIN_LIGHT_SIZE = 12;

export const localPerception: Perception = {
    async roadUsers(image) {
        const { width, height } = ROAD_INPUT;
        const data = resample(image, wholeOf(image), width, height, true);
        const output = await runModel("road", "image", { type: "uint8", data, dims: [1, height, width, 3] });
        return decodeRoadUsers(outputOf(output, "detections").data, image.width, image.height);
    },
    async signs(image, region = wholeOf(image)) {
        const { width, height } = SIGN_INPUT;
        const pixels = resample(image, region, width, height);
        const plane = width * height;
        const data = new Float32Array(plane * 3);
        for (let i = 0; i < plane; i += 1) {
            data[i] = pixels[i * 3]! / 255;
            data[plane + i] = pixels[i * 3 + 1]! / 255;
            data[2 * plane + i] = pixels[i * 3 + 2]! / 255;
        }
        const output = await runModel("signs", "pixel_values", { type: "float32", data, dims: [1, 3, height, width] });
        const found = decodeSigns(outputOf(output, "scores").data, outputOf(output, "boxes").data, region.w, region.h);
        return found.map((d) => ({ ...d, x: d.x + region.x, y: d.y + region.y }));
    },
    async road(image) {
        const { width, height } = LANE_INPUT;
        const data = resample(image, wholeOf(image), width, height, true);
        const output = await runModel("lanes", "image", { type: "uint8", data, dims: [1, height, width, 3] });
        const masks = Float32Array.from(outputOf(output, "masks").data);
        const plane = width * height;
        return { width, height, line: masks.subarray(0, plane), drivable: masks.subarray(plane, 2 * plane) };
    },
    async lightState(image, box) {
        if (Math.max(box.w, box.h) < MIN_LIGHT_SIZE) return "unknown";
        const crop = resample(image, box, LIGHT_SIDE, LIGHT_SIDE, true);
        const data = box.h > box.w * UPRIGHT ? turnedLeft(crop, LIGHT_SIDE) : crop;
        const output = await runModel("lightState", "image", {
            type: "uint8",
            data,
            dims: [1, LIGHT_SIDE, LIGHT_SIDE, 3],
        });
        const probs = outputOf(output, "probabilities").data;
        return LIGHT_STATES.find((_, i) => probs[i]! >= MIN_LIGHT_PROB) ?? "unknown";
    },
    vehicleType: {
        minSize: 48,
        cut: (image, box) => resample(image, padded(box, VEHICLE_PADDING, image), VEHICLE_SIDE, VEHICLE_SIDE, true),
        async judge(crops, detected) {
            const views: number[][] = [];
            for (const data of crops) {
                const output = await runModel("vehicleType", "image", {
                    type: "uint8",
                    data,
                    dims: [1, VEHICLE_SIDE, VEHICLE_SIDE, 3],
                });
                views.push(Array.from(outputOf(output, "probabilities").data));
            }
            return refinedType(detected, views);
        },
    },
    vehicleView: {
        minSize: 48,
        cut: (image, box) => resample(image, padded(box, VEHICLE_PADDING, image), VEHICLE_SIDE, VEHICLE_SIDE, true),
        async judge(crops) {
            const views: number[][] = [];
            for (const data of crops) {
                const output = await runModel("vehicleView", "image", {
                    type: "uint8",
                    data,
                    dims: [1, VEHICLE_SIDE, VEHICLE_SIDE, 3],
                });
                views.push(Array.from(outputOf(output, "probabilities").data));
            }
            return meanView(views);
        },
    },
};
