import { ct } from "./copy.js";
import { plateCountryName, plateFlag } from "./plate-badge.js";
import { plateIsUncertain, type PlaybackPlateReading } from "./plate-hit.js";

/** Builds the hover or tap reading: best number, origin, city, and uncertainty. */
export function paintPlateCallout(node: HTMLElement, reading: PlaybackPlateReading): void {
    node.replaceChildren();
    node.append(text("plate-callout-number", reading.number));
    if (reading.country) {
        const origin = text("plate-callout-origin", "");
        const flag = plateFlag(reading.country);
        if (flag) {
            const mark = document.createElement("span");
            mark.className = "plate-callout-flag";
            mark.setAttribute("aria-hidden", "true");
            mark.textContent = flag;
            origin.append(mark);
        }
        origin.append(document.createTextNode(plateCountryName(reading.country)));
        node.append(origin);
    }
    if (reading.city) node.append(text("plate-callout-city", reading.city));
    if (plateIsUncertain(reading)) node.append(text("plate-callout-uncertain", ct("plateUncertain")));
    node.setAttribute("aria-label", calloutLabel(reading));
}

function calloutLabel(reading: PlaybackPlateReading): string {
    const parts = [reading.number];
    if (reading.country) parts.push(plateCountryName(reading.country));
    if (reading.city) parts.push(reading.city);
    if (plateIsUncertain(reading)) parts.push(ct("plateUncertain"));
    return parts.join(", ");
}

function text(className: string, value: string): HTMLElement {
    const node = document.createElement("div");
    node.className = className;
    node.textContent = value;
    return node;
}
