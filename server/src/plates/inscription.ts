import { readBandText } from "./band-ocr.js";
import { parseInscription } from "./format.js";
import { cropImage, type Rect, type RgbImage } from "./image.js";
import type { InscriptionPlace } from "./layouts.js";
import type { PlateRegion } from "./regions/lookup.js";
import { plateDistance } from "./vote.js";

const MIN_INSCRIPTION_CONFIDENCE = 0.5;
/** Cuts tried in order, as shares of the crop; detector boxes vary in margin. */
const CUTS: Readonly<Record<InscriptionPlace, readonly Rect[]>> = {
    bottom: [
        { x: 0.1, y: 0.78, w: 0.8, h: 0.22 },
        { x: 0.1, y: 0.7, w: 0.8, h: 0.25 },
    ],
    "top-right": [
        { x: 0.1, y: 0, w: 0.9, h: 0.28 },
        { x: 0.1, y: 0.05, w: 0.9, h: 0.3 },
    ],
};

/** Reads the region printed beside the plate text. */
export async function readInscription(
    image: RgbImage,
    place: InscriptionPlace,
    countryCode: string,
): Promise<PlateRegion | null> {
    for (const cut of CUTS[place]) {
        const crop = cropImage(image, {
            x: cut.x * image.width,
            y: cut.y * image.height,
            w: cut.w * image.width,
            h: cut.h * image.height,
        });
        if (!crop || crop.height < 6) continue;
        const read = await readBandText(crop);
        if (!read || read.confidence < MIN_INSCRIPTION_CONFIDENCE) continue;
        const code = place === "top-right" ? codeAfterCountryName(read.text) : read.text;
        const region = code ? parseInscription(code, countryCode) : null;
        if (region) return region;
    }
    return null;
}

/** Thai bus and truck plates print the province code right of "THAILAND". */
export function codeAfterCountryName(text: string): string | null {
    const match = /^([A-Z]{6,10})(\d{2,3})$/.exec(text);
    return match && plateDistance(match[1]!, "THAILAND") <= 2 ? match[2]! : null;
}
