import { decodeRoadUsers, decodeSigns, ROAD_INPUT, SIGN_INPUT } from "./detect.js";
import { resample, wholeOf } from "./image.js";
import { lightColor } from "./light-color.js";
import { outputOf, runModel } from "./models.js";
import type { Perception } from "./perception.js";

const LANE_INPUT = { width: 512, height: 288 };

export const localPerception: Perception = {
    async roadUsers(image) {
        const { width, height } = ROAD_INPUT;
        const data = resample(image, wholeOf(image), width, height, true);
        const output = await runModel("road", "image", { type: "uint8", data, dims: [1, height, width, 3] });
        return decodeRoadUsers(outputOf(output, "detections").data, image.width, image.height);
    },
    async signs(image) {
        const { width, height } = SIGN_INPUT;
        const pixels = resample(image, wholeOf(image), width, height);
        const plane = width * height;
        const data = new Float32Array(plane * 3);
        for (let i = 0; i < plane; i += 1) {
            data[i] = pixels[i * 3]! / 255;
            data[plane + i] = pixels[i * 3 + 1]! / 255;
            data[2 * plane + i] = pixels[i * 3 + 2]! / 255;
        }
        const output = await runModel("signs", "pixel_values", { type: "float32", data, dims: [1, 3, height, width] });
        return decodeSigns(outputOf(output, "scores").data, outputOf(output, "boxes").data, image.width, image.height);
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
        return lightColor(image, box);
    },
};
