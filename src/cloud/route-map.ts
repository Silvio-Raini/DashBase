// The library map uses the same basemap, corridor and corner controls as the
// editor's map of all trips. It only draws approved routes.

import { channelLabel, ct } from "./copy.js";
import { navigate } from "./navigation.js";
import { t } from "../i18n/index.js";
import { getUnits, subscribeUnitsChange } from "../units-pref.js";
import { MapAttributionControl } from "../ui/map-attribution-control.js";
import { MapScaleControl } from "../ui/map-controls.js";
import { getMapProvider } from "../ui/map-provider.js";
import { transformMapTileRequest } from "../ui/map-tile-cache.js";
import { themeColors } from "../ui/theme.js";
import { EMPTY_MAP_STYLE, loadMaplibre, registerViewerMap, viewerMapColors } from "../ui/viewer-map-registry.js";
import { TRACK_HALO_WIDTH_PX, TRACK_OUTLINE_WIDTH_PX } from "../ui/map-track.js";
import {
    editorTimeFromRouteHit,
    libraryRouteOpenHash,
    routeTimeAlongSegment,
    type RouteHitPoint,
} from "./route-hit.js";

export interface RouteTrack {
    assetId: string;
    points: RouteHitPoint[];
    cutStartSec: number;
    hasPoster: boolean;
    channel: string | null;
}

interface DrawnRoute {
    assetId: string;
    points: RouteHitPoint[];
    line: [number, number][];
    cutStartSec: number;
    hasPoster: boolean;
    channel: string | null;
}

interface RouteHit {
    route: DrawnRoute;
    fileTimeSec: number | null;
}

// One trip's corridor on the editor map. Wider only where several trips share a road.
const CORE_WIDTH_PX = 3;
const CORRIDOR_FEATHER_PX = 8;
const CORRIDOR_BACKDROP_OPACITY = 0.85;
const FRAME_MAX_ZOOM = 15;
const SOURCE_ID = "cloud-routes";
const LAYER_IDS = ["cloud-routes-core", "cloud-routes-outline", "cloud-routes-halo", "cloud-routes-backdrop"] as const;

let closeCurrent: (() => void) | null = null;

export function closeRouteMap(): void {
    closeCurrent?.();
    closeCurrent = null;
}

export function openRouteMap(host: HTMLElement, tracks: RouteTrack[]): void {
    closeRouteMap();
    let closed = false;
    let map: import("maplibre-gl").Map | null = null;
    let unregister: (() => void) | null = null;
    let unsubscribeUnits: (() => void) | null = null;
    const routes = tracks
        .map((track) => ({
            assetId: track.assetId,
            points: track.points,
            line: track.points.map((point) => [point.lon, point.lat] as [number, number]),
            cutStartSec: track.cutStartSec,
            hasPoster: track.hasPoster,
            channel: track.channel,
        }))
        .filter((route) => route.line.length > 1);
    const lines = routes.map((route) => route.line);
    (host as HTMLElement & { drawnRoutes?: [number, number][][] }).drawnRoutes = lines;
    const onResize = (): void => {
        map?.resize();
    };

    closeCurrent = () => {
        if (closed) return;
        closed = true;
        window.removeEventListener("resize", onResize);
        unsubscribeUnits?.();
        unregister?.();
        map?.remove();
        map = null;
        host.querySelector(".route-map-preview")?.remove();
    };

    void mount().catch(() => {
        if (!closed) closeRouteMap();
    });

    async function mount(): Promise<void> {
        const maplibre = await loadMaplibre();
        if (closed || !host.isConnected) return;
        const created = new maplibre.Map({
            container: canvas(),
            style: EMPTY_MAP_STYLE,
            center: [0, 20],
            zoom: 1,
            attributionControl: false,
            refreshExpiredTiles: true,
            crossSourceCollisions: false,
            validateStyle: false,
            transformRequest: transformMapTileRequest,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            maxPitch: 0,
            doubleClickZoom: false,
        });
        if (closed) {
            created.remove();
            return;
        }
        map = created;
        created.touchZoomRotate.disableRotation();
        created.keyboard.disableRotation();
        const attribution = new MapAttributionControl(getMapProvider());
        created.addControl(attribution, "bottom-right");
        const scale = new MapScaleControl({ maxWidth: 120, unit: getUnits() });
        created.addControl(scale, "bottom-left");
        unsubscribeUnits = subscribeUnitsChange((unit) => scale.setUnit(unit));
        // A style swap resets the camera until the user has moved the map.
        let follow = true;
        created.on("movestart", (event) => {
            if (event.originalEvent) follow = false;
        });
        created.on("style.load", () => {
            if (map !== created) return;
            addCorridor(created, routes);
            if (follow) frame(created, maplibre, lines);
        });
        const preview = routePreview(host);
        const hoverPreview = window.matchMedia("(hover: hover) and (pointer: fine)");
        created.on("mousemove", (event) => {
            const hit = nearestRoute(created, event.point, routes);
            created.getCanvas().style.cursor = hit ? "pointer" : "";
            const pointer = event.originalEvent;
            const fromMouse = pointer instanceof MouseEvent && pointer.type.startsWith("mouse");
            if (!hoverPreview.matches || !fromMouse || pointer.buttons !== 0) {
                preview.hide();
                return;
            }
            if (!hit) {
                preview.hide();
                return;
            }
            preview.show(hit.route, event.point);
        });
        created.on("mouseout", () => {
            created.getCanvas().style.cursor = "";
            preview.hide();
        });
        created.on("mousedown", () => {
            preview.hide();
        });
        created.on("click", (event) => {
            preview.hide();
            const hit = nearestRoute(created, event.point, routes);
            if (!hit) return;
            const editorTime = editorTimeFromRouteHit(hit.fileTimeSec, hit.route.cutStartSec);
            navigate(libraryRouteOpenHash(hit.route.assetId, editorTime));
        });
        unregister = registerViewerMap({
            map: created,
            surface: "trips",
            attribution,
            onContextLost: () => undefined,
        });
        window.addEventListener("resize", onResize);
        controls(
            created,
            maplibre,
            lines,
            () => {
                follow = true;
            },
            () => {
                follow = false;
            },
        );
        created.resize();
    }

    function canvas(): HTMLElement {
        const node = document.createElement("div");
        node.className = "route-map-canvas";
        host.replaceChildren(node);
        return node;
    }

    function controls(
        created: import("maplibre-gl").Map,
        maplibre: Awaited<ReturnType<typeof loadMaplibre>>,
        geometry: [number, number][][],
        onFrame: () => void,
        onMove: () => void,
    ): void {
        const counter = document.createElement("div");
        counter.className = "trip-map-counter";
        counter.role = "status";
        counter.textContent = t("tripMap.counter", { n: geometry.length, total: geometry.length });
        const start = document.createElement("div");
        start.className = "trip-map-corner trip-map-corner--start";
        start.append(counter);

        const fit = iconButton(
            t("tripMap.fit"),
            '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>',
            () => {
                onFrame();
                frame(created, maplibre, geometry);
            },
        );
        const zoom = document.createElement("div");
        zoom.className = "trip-map-zoom";
        zoom.append(
            iconButton(t("map.ctrl.zoomIn"), '<path d="M5 12h14"/><path d="M12 5v14"/>', () => {
                onMove();
                created.zoomIn();
            }),
            iconButton(t("map.ctrl.zoomOut"), '<path d="M5 12h14"/>', () => {
                onMove();
                created.zoomOut();
            }),
        );
        const end = document.createElement("div");
        end.className = "trip-map-corner trip-map-corner--end";
        end.append(fit, zoom);
        const hint = document.createElement("div");
        hint.className = "trip-map-hint";
        hint.textContent = ct("openRoute");
        host.append(start, end, hint);
    }
}

function iconButton(label: string, paths: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "map-control-btn";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    button.addEventListener("click", onClick);
    return button;
}

const ROUTE_HIT_PX = 16;

/** The route whose drawn line passes closest to the pointer, within a finger's width. */
function nearestRoute(
    map: import("maplibre-gl").Map,
    point: { x: number; y: number },
    routes: DrawnRoute[],
): RouteHit | null {
    let best: RouteHit | null = null;
    let bestDistance = ROUTE_HIT_PX;
    for (const route of routes) {
        let previous: { x: number; y: number } | null = null;
        let previousPoint: RouteHitPoint | null = null;
        for (let index = 0; index < route.line.length; index++) {
            const coord = route.line[index]!;
            const current = route.points[index]!;
            const projected = map.project(coord);
            if (previous && previousPoint) {
                const hit = hitOnSegment(point.x, point.y, previous.x, previous.y, projected.x, projected.y);
                if (hit.distance <= bestDistance) {
                    bestDistance = hit.distance;
                    best = {
                        route,
                        fileTimeSec: routeTimeAlongSegment(previousPoint, current, hit.fraction),
                    };
                }
            }
            previous = projected;
            previousPoint = current;
        }
    }
    return best;
}

function hitOnSegment(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
): { distance: number; fraction: number } {
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const fraction = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length));
    return { distance: Math.hypot(px - ax - fraction * dx, py - ay - fraction * dy), fraction };
}

const PREVIEW_WIDTH_PX = 160;
const PREVIEW_HEIGHT_PX = 90;
const PREVIEW_GAP_PX = 12;

/** Poster card for mouse hover. It loads the library JPEG and never opens the video. */
function routePreview(host: HTMLElement): {
    show: (route: DrawnRoute, point: { x: number; y: number }) => void;
    hide: () => void;
} {
    const card = document.createElement("div");
    card.className = "route-map-preview";
    card.hidden = true;
    host.append(card);
    let shownId: string | null = null;

    return {
        show(route, point) {
            if (shownId !== route.assetId) {
                shownId = route.assetId;
                card.replaceChildren(previewFace(route));
            }
            card.hidden = false;
            const maxLeft = Math.max(0, host.clientWidth - PREVIEW_WIDTH_PX);
            const maxTop = Math.max(0, host.clientHeight - PREVIEW_HEIGHT_PX);
            const left = Math.min(maxLeft, Math.max(0, point.x + PREVIEW_GAP_PX));
            const top = Math.min(maxTop, Math.max(0, point.y + PREVIEW_GAP_PX));
            card.style.left = `${left}px`;
            card.style.top = `${top}px`;
        },
        hide() {
            card.hidden = true;
        },
    };
}

function previewFace(route: DrawnRoute): HTMLElement {
    if (!route.hasPoster) return posterPlaceholder(route.channel);
    const img = document.createElement("img");
    img.alt = "";
    img.src = `/api/assets/${route.assetId}/poster`;
    img.addEventListener("error", () => {
        img.replaceWith(posterPlaceholder(route.channel));
    });
    return img;
}

function posterPlaceholder(channel: string | null): HTMLElement {
    const fallback = document.createElement("div");
    fallback.className = "poster-fallback";
    fallback.textContent = channelLabel(channel) ?? "●";
    return fallback;
}

function addCorridor(map: import("maplibre-gl").Map, routes: DrawnRoute[]): void {
    for (const id of LAYER_IDS) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
    if (routes.length === 0) return;
    map.addSource(SOURCE_ID, {
        type: "geojson",
        data: {
            type: "FeatureCollection",
            features: routes.map((route) => ({
                type: "Feature" as const,
                properties: { assetId: route.assetId },
                geometry: { type: "LineString" as const, coordinates: route.line },
            })),
        },
    });
    const colors = themeColors();
    const layout = { "line-join": "round", "line-cap": "round" } as const;
    if (map.getLayersOrder().length > 0) {
        map.addLayer({
            id: "cloud-routes-backdrop",
            type: "line",
            source: SOURCE_ID,
            layout,
            paint: {
                "line-color": viewerMapColors().background,
                "line-width": CORE_WIDTH_PX + 2 * CORRIDOR_FEATHER_PX,
                "line-blur": CORRIDOR_FEATHER_PX,
                "line-opacity": CORRIDOR_BACKDROP_OPACITY,
            },
        });
    }
    const passes = [
        {
            id: "cloud-routes-halo",
            width: CORE_WIDTH_PX + 2 * (TRACK_OUTLINE_WIDTH_PX + TRACK_HALO_WIDTH_PX),
            color: colors.trackHalo,
        },
        {
            id: "cloud-routes-outline",
            width: CORE_WIDTH_PX + 2 * TRACK_OUTLINE_WIDTH_PX,
            color: colors.trackOutline,
        },
        { id: "cloud-routes-core", width: CORE_WIDTH_PX, color: colors.trackCorridor },
    ];
    for (const pass of passes) {
        map.addLayer({
            id: pass.id,
            type: "line",
            source: SOURCE_ID,
            layout,
            paint: { "line-width": pass.width, "line-color": pass.color },
        });
    }
}

function frame(
    map: import("maplibre-gl").Map,
    maplibre: Awaited<ReturnType<typeof loadMaplibre>>,
    lines: [number, number][][],
): void {
    const origin = lines[0]?.[0];
    if (!origin) return;
    const bounds = new maplibre.LngLatBounds(origin, origin);
    for (const line of lines) for (const point of line) bounds.extend(point);
    map.resize();
    map.fitBounds(bounds, { padding: 48, maxZoom: FRAME_MAX_ZOOM, duration: 0 });
}
