import { cloudLang, ct } from "./copy.js";
import { el } from "./elements.js";
import { type PlateInput, plateDesign, plateDesignCountry, plateScreenScale } from "./plate-design.js";
import { drawPlate } from "./plate-drawing.js";

export interface PlateFace extends PlateInput {
    city: string | null;
}

/** Draws the plate in the issuing country's design, with flag, country and city. */
export function plateBadge(plate: PlateFace, size: "list" | "detail" = "list"): HTMLElement {
    const wrap = el("div", `plate-face plate-face--${size}`);
    const design = plateDesign(plate);
    const badge = el("div", `plate-badge plate-badge--${plateDesignCountry(plate)?.toLowerCase() ?? "plain"}`);
    badge.setAttribute("aria-hidden", "true");
    badge.style.setProperty("--plate-scale", plateScreenScale(design).toFixed(3));
    badge.style.setProperty("--plate-aspect", `${design.width} / ${design.height}`);
    badge.append(drawPlate(design, plate));
    wrap.append(badge, plateMeta(plate));
    return wrap;
}

export function plateCountryName(country: string | null): string {
    if (!country) return ct("unknownCountry");
    const code = country.toUpperCase();
    // Owners may type any text as the country; Intl throws on all but region codes.
    if (!/^(?:[A-Z]{2}|\d{3})$/.test(code)) return country;
    const locale = cloudLang() === "de" ? "de" : "en";
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? country;
}

export function plateFlag(country: string | null): string {
    if (!country || !/^[A-Za-z]{2}$/.test(country)) return "";
    const chars = [...country.toUpperCase()].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65);
    return String.fromCodePoint(...chars);
}

function plateMeta(plate: PlateFace): HTMLElement {
    const meta = el("div", "plate-face-meta");
    const country = el("span", "plate-face-country");
    const flag = plateFlag(plate.country);
    if (flag) {
        const mark = el("span", "plate-face-flag", flag);
        mark.setAttribute("aria-hidden", "true");
        country.append(mark);
    }
    country.append(document.createTextNode(plateCountryName(plate.country)));
    meta.append(country);
    if (plate.city) meta.append(el("span", "plate-face-city", plate.city));
    return meta;
}
