import {
    fitText,
    PLATE_PAINT,
    type PlateBand,
    type PlateDesign,
    type PlateEmblem,
    type PlateInput,
    type PlateLine,
    type PlatePaint,
    plateLineText,
    splitFirstGroup,
    splitInHalf,
    textAdvance,
} from "./plate-design.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const BAND_WIDTH = 52;
const PADDING = 20;
/** Below this share of its intended height, a long number breaks into two lines. */
const MIN_LINE_SHARE = 0.62;

type Attrs = Record<string, string | number>;

function node<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}): SVGElementTagNameMap[K] {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) {
        element.setAttribute(name, typeof value === "number" ? String(Math.round(value * 10) / 10) : value);
    }
    return element;
}

function rect(x: number, y: number, width: number, height: number, paint: PlatePaint, extra: Attrs = {}) {
    return node("rect", { x, y, width, height, fill: PLATE_PAINT[paint], ...extra });
}

function circle(cx: number, cy: number, r: number, paint: PlatePaint, extra: Attrs = {}) {
    return node("circle", { cx, cy, r, fill: PLATE_PAINT[paint], ...extra });
}

function path(d: string, paint: PlatePaint | "none", extra: Attrs = {}) {
    return node("path", { d, fill: paint === "none" ? "none" : PLATE_PAINT[paint], ...extra });
}

function stroke(d: string, paint: PlatePaint, width: number) {
    return path(d, "none", { stroke: PLATE_PAINT[paint], "stroke-width": width });
}

/** One line of text centred on (cx, cy). */
function label(
    text: string,
    cx: number,
    cy: number,
    capHeight: number,
    maxWidth: number,
    paint: PlatePaint,
    squeeze?: number,
): SVGTextElement {
    const fit = fitText(text, capHeight, maxWidth, squeeze);
    const element = node("text", {
        x: cx - fit.width / 2,
        y: cy + fit.baseline,
        "font-size": fit.fontSize,
        textLength: fit.width,
        lengthAdjust: "spacingAndGlyphs",
        fill: PLATE_PAINT[paint],
    });
    element.textContent = text;
    return element;
}

/** Keeps a replaced separator in the text content of the number. */
function hiddenGap(gap: string): SVGTextElement[] {
    if (!gap) return [];
    const element = node("text", { "fill-opacity": 0, "font-size": 1 });
    element.textContent = gap;
    return [element];
}

/** Draws the plate as SVG in millimetres; CSS sets its size on screen. */
export function drawPlate(design: PlateDesign, input: PlateInput): SVGSVGElement {
    const { width, height } = design;
    const svg = node("svg", { viewBox: `0 0 ${width} ${height}`, focusable: "false" });
    svg.append(rect(0, 0, width, height, design.ground, { class: "plate-badge-ground" }), ...drawRim(design));

    let left = 0;
    let right = width;
    let top = 0;
    let bottom = height;
    const overlays: SVGElement[] = [];

    const number = input.number.trim();
    const boxed = design.regionBox?.pattern.exec(number);

    if (design.left) {
        left = design.left.width ?? BAND_WIDTH;
        drawBand(svg, overlays, design, design.left, input, 0, left);
    }
    if (design.right) {
        const size = design.right.width ?? BAND_WIDTH;
        right = width - size;
        drawBand(svg, overlays, design, design.right, input, right, size);
    }
    if (boxed && design.regionBox) {
        const size = 130;
        right = width - size;
        overlays.push(rect(right - 1.5, 0, 3, height, design.rim));
        const { code, emblem } = design.regionBox;
        const cx = right + size / 2;
        if (code) {
            overlays.push(label(code, emblem ? cx - 18 : cx, height - 22, 17, 60, design.ink));
            if (emblem) overlays.push(drawEmblem(emblem, cx + 30, height - 22, 26));
        }
    }

    const lineHeight = Math.max(22, height * 0.22);
    const topText = plateLineText(design.top, input);
    if (design.top && (topText || design.top.paint)) {
        top = lineHeight;
        drawLine(svg, overlays, design, design.top, topText, input, left, right, 0, lineHeight);
    }
    const bottomText = plateLineText(design.bottom, input);
    if (design.bottom && bottomText) {
        bottom = height - lineHeight;
        drawLine(svg, overlays, design, design.bottom, bottomText, input, left, right, bottom, lineHeight);
    }

    svg.append(...overlays);

    const area = bottom - top;
    const cy = top + area / 2 + (top > 0 && bottom === height ? -3 : 0) + (bottom < height && top === 0 ? 3 : 0);
    const capHeight = Math.min(area * (area < height ? 0.66 : 0.64), 100);
    let start = left + PADDING;
    const end = right - PADDING;
    if (design.before) {
        svg.append(drawEmblem(design.before, start + 24, cy, 48));
        start += 58;
    }

    const group = node("g", { class: "plate-badge-number" });
    if (boxed && design.regionBox) {
        const whole = boxed[0];
        const main = boxed[1]!;
        const region = boxed[2]!;
        const gap = whole.slice(main.length, whole.length - region.length);
        const hasCode = Boolean(design.regionBox.code);
        group.append(
            label(main, (start + end) / 2, cy, capHeight, end - start, design.ink, design.squeeze),
            ...hiddenGap(gap),
            label(region, (right + width) / 2, hasCode ? 40 : cy, hasCode ? 50 : capHeight, 104, design.ink),
        );
    } else {
        group.append(...drawNumber(design, input, number, start, end, cy, capHeight, area));
    }
    svg.append(group);
    return svg;
}

function drawNumber(
    design: PlateDesign,
    input: PlateInput,
    number: string,
    start: number,
    end: number,
    cy: number,
    capHeight: number,
    area: number,
): SVGElement[] {
    const room = end - start;
    const cx = (start + end) / 2;
    const { ink, squeeze } = design;
    const whole = fitText(number, capHeight, room, squeeze);
    const wanted = fitText(number, capHeight, Number.POSITIVE_INFINITY, squeeze);

    if (whole.fontSize < wanted.fontSize * MIN_LINE_SHARE && number.length > 8) {
        const { head, gap, tail } = splitInHalf(number);
        const lineCap = Math.min(capHeight, area * 0.34);
        const longest = textAdvance(head) > textAdvance(tail) ? head : tail;
        const shared = fitText(longest, lineCap, room, squeeze).baseline * 2;
        const offset = area * 0.22;
        return [
            label(head, cx, cy - offset, shared, room, ink, squeeze),
            ...hiddenGap(gap),
            label(tail, cx, cy + offset, shared, room, ink, squeeze),
        ];
    }

    const split = design.mark ? splitFirstGroup(number, design, input.regionCode) : null;
    if (!split || !design.mark) return [label(number, cx, cy, capHeight, room, ink, squeeze)];

    const markSize = markWidth(design.mark);
    const gapWidth = markSize + 18;
    const joined = split.head + split.tail;
    const fit = fitText(joined, capHeight, room - gapWidth, squeeze);
    const cap = fit.baseline * 2;
    const scale = fit.width / fitText(joined, cap, Number.POSITIVE_INFINITY, squeeze).width;
    const headWidth = fitText(split.head, cap, Number.POSITIVE_INFINITY, squeeze).width * scale;
    const tailWidth = fit.width - headWidth;
    const x = cx - (fit.width + gapWidth) / 2;
    return [
        label(split.head, x + headWidth / 2, cy, cap, headWidth, ink, squeeze),
        ...hiddenGap(split.gap),
        drawEmblem(design.mark, x + headWidth + gapWidth / 2, cy, markSize, ink),
        label(split.tail, x + headWidth + gapWidth + tailWidth / 2, cy, cap, tailWidth, ink, squeeze),
    ];
}

function markWidth(emblem: PlateEmblem): number {
    if (emblem === "dot") return 10;
    if (emblem === "seals-de") return 30;
    return emblem.startsWith("sticker") ? 22 : 34;
}

function drawRim(design: PlateDesign): SVGElement[] {
    const { width, height, rim } = design;
    switch (design.rimStyle ?? "inset") {
        case "none":
            return [];
        case "stripes":
            return [rect(0, 0, width, 7, rim), rect(0, height - 7, width, 7, rim)];
        case "edge":
            return [
                node("rect", {
                    x: 3,
                    y: 3,
                    width: width - 6,
                    height: height - 6,
                    fill: "none",
                    stroke: PLATE_PAINT[rim],
                    "stroke-width": 6,
                    rx: 8,
                }),
            ];
        default:
            return [
                node("rect", {
                    x: 4.5,
                    y: 4.5,
                    width: width - 9,
                    height: height - 9,
                    fill: "none",
                    stroke: PLATE_PAINT[rim],
                    "stroke-width": 3,
                    rx: 7,
                }),
            ];
    }
}

function drawBand(
    svg: SVGSVGElement,
    overlays: SVGElement[],
    design: PlateDesign,
    band: PlateBand,
    input: PlateInput,
    x: number,
    width: number,
): void {
    const { height } = design;
    const ink = band.ink ?? design.ink;
    const cx = x + width / 2;
    const code = band.hasRegionCode ? (input.regionCode?.trim().toUpperCase() ?? "") : (band.code ?? "");
    if (band.paint) svg.append(rect(x, 0, width, height, band.paint, { class: "plate-badge-band" }));
    const group = node("g", { class: "plate-badge-code" });
    const emblemSize = Math.min(width - 14, band.emblem?.startsWith("crest") && !code ? 60 : 42);
    if (band.emblem) {
        const isFlag = band.emblem.startsWith("flag");
        group.append(
            drawEmblem(
                band.emblem,
                cx,
                code || band.hasRegionCode ? 33 : height / 2,
                isFlag ? width - 14 : emblemSize,
                ink,
            ),
        );
    }
    if (code) {
        const cy = band.emblem || band.hasRegionCode ? height - 26 : height * 0.68;
        group.append(
            label(code, cx, band.emblem || band.hasRegionCode || band.paint ? cy : height / 2, 27, width - 10, ink),
        );
    }
    overlays.push(group);
}

function drawLine(
    svg: SVGSVGElement,
    overlays: SVGElement[],
    design: PlateDesign,
    line: PlateLine,
    text: string,
    input: PlateInput,
    left: number,
    right: number,
    y: number,
    height: number,
): void {
    const ink = line.ink ?? design.ink;
    if (line.paint) svg.append(rect(left, y, right - left, height, line.paint, { class: "plate-badge-band" }));
    const isTop = y === 0;
    const cy = y + height / 2 + (line.paint ? 0 : isTop ? 4 : -4);
    const size = height * 0.78;
    const cx = (left + right) / 2;
    if (line.start) overlays.push(drawEmblem(line.start, left + 14 + size / 2, cy, size, ink));
    if (line.end) overlays.push(drawEmblem(line.end, right - 14 - size / 2, cy, size, ink));
    const endCode = line.hasRegionCodeAtEnd ? input.regionCode?.trim() : "";
    if (endCode) overlays.push(label(endCode, right - 44, cy, height * 0.55, 56, ink));
    if (text) {
        const cap = height * (line.paint ? 0.52 : 0.5);
        overlays.push(label(text, cx, cy, cap, right - left - (line.start || endCode ? 150 : 60), ink, 1.1));
    }
}

const SHIELD = "M-16 -20H16V2C16 12 8 18 0 22C-8 18 -16 12 -16 2Z";

function shield(paint: PlatePaint, ...inner: SVGElement[]): SVGElement[] {
    return [path(SHIELD, paint), ...inner, stroke(SHIELD, "black", 1.2)];
}

function rows(...paints: PlatePaint[]): SVGElement[] {
    const h = 24 / paints.length;
    return paints.map((paint, i) => rect(-18, -12 + i * h, 36, h + 0.2, paint));
}

function columns(...paints: PlatePaint[]): SVGElement[] {
    const w = 36 / paints.length;
    return paints.map((paint, i) => rect(-18 + i * w, -12, w + 0.2, 24, paint));
}

function star(cx: number, cy: number, r: number, paint: PlatePaint): SVGElement {
    const points: string[] = [];
    for (let i = 0; i < 10; i += 1) {
        const angle = (Math.PI / 5) * i - Math.PI / 2;
        const radius = i % 2 === 0 ? r : r * 0.42;
        points.push(`${(cx + Math.cos(angle) * radius).toFixed(1)} ${(cy + Math.sin(angle) * radius).toFixed(1)}`);
    }
    return path(`M${points.join("L")}Z`, paint);
}

/** Emblems are drawn around the origin in a box about 40 units wide. */
function emblemShapes(emblem: PlateEmblem, ink: PlatePaint): SVGElement[] {
    switch (emblem) {
        case "eu":
            return Array.from({ length: 12 }, (_, i) => {
                const angle = (Math.PI / 6) * i;
                return star(Math.cos(angle) * 15, Math.sin(angle) * 15, 3.6, "euYellow");
            });
        case "mercosur":
            return [
                stroke("M-16 8Q0 -2 16 8", "green", 3),
                circle(-8, -4, 2.6, "white"),
                circle(0, -10, 2.6, "white"),
                circle(8, -4, 2.6, "white"),
                circle(0, 0, 2.6, "white"),
            ];
        case "chakra":
            return [
                circle(0, 0, 15, "white", { stroke: PLATE_PAINT.chinaBlue, "stroke-width": 3 }),
                circle(0, 0, 7, "paleBlue"),
            ];
        case "taegeuk":
            return [
                circle(0, 0, 14, "white"),
                path("M-10 0A10 10 0 0 1 10 0Z", "red"),
                path("M-10 0A10 10 0 0 0 10 0Z", "chinaBlue"),
            ];
        case "flag-no":
            return [
                rect(-18, -12, 36, 24, "red"),
                rect(-9, -12, 8, 24, "white"),
                rect(-18, -4, 36, 8, "white"),
                rect(-7, -12, 4, 24, "euBlue"),
                rect(-18, -2, 36, 4, "euBlue"),
            ];
        case "flag-is":
            return [
                rect(-18, -12, 36, 24, "chinaBlue"),
                rect(-9, -12, 8, 24, "white"),
                rect(-18, -4, 36, 8, "white"),
                rect(-7, -12, 4, 24, "red"),
                rect(-18, -2, 36, 4, "red"),
            ];
        case "flag-ua":
            return rows("sky", "euYellow");
        case "flag-md":
            return [...columns("chinaBlue", "euYellow", "red"), circle(0, 0, 4, "orange")];
        case "flag-by":
            return [
                rect(-18, -12, 36, 16, "red"),
                rect(-18, 4, 36, 8, "green"),
                rect(-18, -12, 5, 24, "white"),
                stroke("M-15.5 -10V10", "red", 2),
            ];
        case "flag-am":
            return rows("red", "chinaBlue", "orange");
        case "flag-az":
            return [...rows("cyan", "red", "green"), circle(0, 0, 3, "white")];
        case "flag-ge":
            return [
                rect(-18, -12, 36, 24, "white"),
                rect(-3, -12, 6, 24, "red"),
                rect(-18, -3, 36, 6, "red"),
                ...[
                    [-10, -7.5],
                    [10, -7.5],
                    [-10, 7.5],
                    [10, 7.5],
                ].map(([x, y]) => rect(x! - 2, y! - 2, 4, 4, "red")),
            ];
        case "flag-il":
            return [
                rect(-18, -12, 36, 24, "white"),
                rect(-18, -10, 36, 3.5, "chinaBlue"),
                rect(-18, 6.5, 36, 3.5, "chinaBlue"),
                stroke("M0 -5L4.5 2.5H-4.5ZM0 5L4.5 -2.5H-4.5Z", "chinaBlue", 1.4),
            ];
        case "flag-kz":
            return [rect(-18, -12, 36, 24, "cyan"), circle(0, -1, 5.5, "euYellow")];
        case "flag-ru":
            return [...rows("white", "chinaBlue", "red"), stroke("M-18 -12H18V12H-18Z", "grey", 1)];
        case "flag-br":
            return [
                rect(-18, -12, 36, 24, "green"),
                path("M0 -9L14 0L0 9L-14 0Z", "euYellow"),
                circle(0, 0, 5, "euBlue"),
            ];
        case "flag-ar":
            return [...rows("paleBlue", "white", "paleBlue"), circle(0, 0, 3, "gold")];
        case "flag-uy":
            return [
                ...rows("white", "chinaBlue", "white", "chinaBlue", "white"),
                rect(-18, -12, 14, 14, "white"),
                circle(-11, -5, 4, "gold"),
            ];
        case "flag-py":
            return rows("red", "white", "chinaBlue");
        case "flag-pe":
            return columns("red", "white", "red");
        case "flag-bh":
            return [
                rect(-18, -12, 36, 24, "red"),
                path(
                    "M-18 -12H-9L-3 -9.6L-9 -7.2L-3 -4.8L-9 -2.4L-3 0L-9 2.4L-3 4.8L-9 7.2L-3 9.6L-9 12H-18Z",
                    "white",
                ),
                stroke("M-18 -12H18V12H-18Z", "grey", 1),
            ];
        case "crest-ch":
            return shield("red", rect(-3.5, -13, 7, 24, "white"), rect(-12, -4.5, 24, 7, "white"));
        case "crest-hr": {
            const cells: SVGElement[] = [];
            for (let r = 0; r < 4; r += 1) {
                for (let c = 0; c < 4; c += 1) {
                    if ((r + c) % 2 === 0 && !(r === 3 && (c === 0 || c === 3)))
                        cells.push(rect(-14 + c * 7, -14 + r * 7, 7, 7, "red"));
                }
            }
            return shield("white", rect(-14, -19, 28, 5, "chinaBlue"), ...cells);
        }
        case "crest-sk":
            return shield(
                "red",
                path("M-13 8Q0 -2 13 8Q8 16 0 21Q-8 16 -13 8Z", "chinaBlue"),
                stroke("M0 -15V6M-6 -10H6M-9 -3H9", "white", 3.5),
            );
        case "crest-hu":
            return shield(
                "red",
                rect(-14, -13, 14, 5, "white"),
                rect(-14, -3, 14, 5, "white"),
                rect(-9, 7, 9, 5, "white"),
                stroke("M7 -14V6M2 -9H12M1 -2H13", "white", 3),
                path("M0 8Q8 2 13 8Q8 16 0 21Z", "green"),
            );
        case "crest-rs":
            return shield("red", stroke("M0 -18V20M-15 -1H15", "white", 4));
        case "crest-mk":
            return [rect(-16, -18, 32, 36, "red"), circle(0, 0, 9, "euYellow")];
        case "crest-me":
            return [circle(0, 0, 19, "red"), circle(0, 0, 11, "gold"), circle(0, 0, 5, "chinaBlue")];
        case "crest-li":
            return shield("gold", rect(-15, 0, 30, 6, "red"), rect(-8, -27, 16, 6, "gold"));
        case "crest-al":
            return [path("M0 -16L6 -6L16 -12L12 4L5 6L6 16L0 11L-6 16L-5 6L-12 4L-16 -12L-6 -6Z", "white")];
        case "crest-ad":
            return shield("gold", rect(-14, -18, 13, 16, "red"), rect(1, -1, 12, 10, "red"));
        case "crest-mc":
            return shield("white", path("M-8 -16L-2 -8L-8 0L-14 -8ZM8 -16L14 -8L8 0L2 -8ZM0 0L6 8L0 16L-6 8Z", "red"));
        case "crest-sm":
            return shield(
                "sky",
                rect(-11, -8, 5, 14, "white"),
                rect(-2.5, -11, 5, 17, "white"),
                rect(6, -8, 5, 14, "white"),
                path("M-14 6H14Q8 16 0 21Q-8 16 -14 6Z", "green"),
            );
        case "seals-de":
            return [
                circle(0, -22, 19, "orange"),
                circle(0, -22, 11, "euYellow"),
                circle(0, -22, 5, "green"),
                circle(0, 22, 19, "grey"),
                circle(0, 22, 12, "white"),
                circle(0, 22, 6, "gold"),
            ];
        case "sticker":
            return [rect(-14, -20, 28, 40, "silver", { rx: 4, stroke: PLATE_PAINT.grey, "stroke-width": 2 })];
        case "sticker-red":
            return [circle(0, -8, 18, "red"), circle(0, -8, 7, "white")];
        case "sticker-yellow":
            return [rect(-18, -22, 36, 44, "euYellow", { rx: 3 })];
        case "dot":
            return [circle(0, 0, 20, ink)];
        case "ring":
            return [
                node("circle", { cx: 0, cy: 0, r: 15, fill: "none", stroke: PLATE_PAINT.euYellow, "stroke-width": 4 }),
            ];
    }
}

function drawEmblem(emblem: PlateEmblem, cx: number, cy: number, size: number, ink: PlatePaint = "black"): SVGGElement {
    const group = node("g", {
        transform: `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${(size / 40).toFixed(3)})`,
    });
    group.append(...emblemShapes(emblem, ink));
    return group;
}
