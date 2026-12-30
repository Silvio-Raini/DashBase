// Connects the plate dialog to the open cloud recording in the player.

import type { Channel } from "../parsers/types.js";
import { remoteSourceUrl } from "../remote-source.js";
import { frameChannels, frameMediaOffset, tripAllCandidates, type TripFrame, type VideoCandidate } from "../trips.js";
import { makeMainCamera, setCameraHidden } from "../ui/camera-arrangement.js";
import { cloudPlaybackWindow } from "../ui/cloud-approve.js";
import { activePlayer, channelPlayers, dom, effectiveMasterChannel } from "../ui/dom.js";
import { isMobileLayout } from "../ui/media-queries.js";
import { videoAttachedFile } from "../ui/player-video-src.js";
import { activeTrip, frameMasterChannel, mainChannel, state, visibleChannels } from "../ui/state.js";
import { cloudStreamUrl } from "./cloud-session.js";
import { isCutPresented } from "./cut-presentation.js";
import { locatePlate, type PlateLocation, type PlateMoment, type PlateSpan } from "./plate-moment.js";

export interface PlatePlayerAsset {
    id: string;
    filename: string;
    channel?: string | null;
    durationSec?: number | null;
}

export interface PlatePlayhead {
    assetId: string;
    /** Seconds in the original file of `assetId`. */
    fileSec: number;
    /** The same moment on the player's timeline. */
    contentSec: number;
    durationSec: number | null;
    video: HTMLVideoElement;
}

export interface PlatePlayer {
    assetIds: readonly string[];
    locate: (assetId: string, span: PlateSpan) => PlateLocation;
    cameraOf: (assetId: string) => Channel | null;
    assetOf: (file: File) => string | null;
    playhead: () => PlatePlayhead | null;
    /** The moment one camera shows, or null when it shows none. */
    playheadOf: (channel: Channel) => PlatePlayhead | null;
    show: (moment: PlateMoment) => Promise<void>;
}

export function createPlatePlayer(assets: readonly PlatePlayerAsset[]): PlatePlayer {
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const only = assets.length === 1 && countCandidates() === 1;

    const belongsTo = (asset: PlatePlayerAsset, file: File): boolean => {
        const url = remoteSourceUrl(file);
        if (url !== null)
            return url === cloudStreamUrl({ id: asset.id }) || url.startsWith(`${cloudStreamUrl({ id: asset.id })}?`);
        return only || file.name === asset.filename;
    };

    const playheadOf = (channel: Channel): PlatePlayhead | null => {
        const trip = activeTrip();
        const frame = trip && state.active ? trip.frames[state.active.frame] : undefined;
        const segment = trip && state.active ? trip.timeline.segments[state.active.frame] : undefined;
        if (!frame || !segment) return null;
        const master = effectiveMasterChannel();
        const video = channelPlayers[channel];
        const file = videoAttachedFile.get(video) ?? frame.channels[channel]?.file;
        const asset = file ? assets.find((row) => belongsTo(row, file)) : undefined;
        if (!asset) return null;
        const contentSec = segment.contentStart + (activePlayer().currentTime || 0) - frameMediaOffset(frame, master);
        // A streaming backend counts in timeline seconds, so derive the file time from the frame.
        const fileSec = state.channelBackends[channel]
            ? contentSec - segment.contentStart + frameMediaOffset(frame, channel)
            : video.currentTime || 0;
        return {
            assetId: asset.id,
            fileSec: Math.max(0, fileSec),
            contentSec: Math.max(0, contentSec),
            durationSec: asset.durationSec ?? (Number.isFinite(video.duration) ? video.duration : null),
            video,
        };
    };

    return {
        assetIds: assets.map((asset) => asset.id),
        locate: (assetId, span) => {
            const asset = byId.get(assetId);
            if (!asset) return { kind: "outside" };
            return locatePlate(state.trips, span, {
                isSource: (candidate) => belongsTo(asset, candidate.file),
                window: isCutPresented() || state.exportModeOpen ? null : cloudPlaybackWindow(),
                fileDurationSec: asset.durationSec,
                masterFor: masterAfterShowing,
            });
        },
        assetOf: (file) => assets.find((row) => belongsTo(row, file))?.id ?? null,
        cameraOf: (assetId) => {
            const asset = byId.get(assetId);
            if (!asset) return null;
            for (const trip of state.trips) {
                for (const frame of trip.frames) {
                    for (const channel of frameChannels(frame)) {
                        const candidate = frame.channels[channel];
                        if (candidate && belongsTo(asset, candidate.file)) return channel;
                    }
                }
            }
            return null;
        },
        playhead: () => {
            const frame = state.active ? activeTrip()?.frames[state.active.frame] : undefined;
            if (!frame) return null;
            const shown = mainChannel();
            return playheadOf(
                frame.channels[shown] && isAttached(channelPlayers[shown]) ? shown : effectiveMasterChannel(),
            );
        },
        playheadOf: (channel) => (isAttached(channelPlayers[channel]) ? playheadOf(channel) : null),
        show: showMoment,
    };
}

function countCandidates(): number {
    const seen = new Set<VideoCandidate>();
    for (const trip of state.trips) for (const candidate of tripAllCandidates(trip)) seen.add(candidate);
    return seen.size;
}

function isAttached(video: HTMLVideoElement): boolean {
    return Boolean(video.getAttribute("src"));
}

/** Side-by-side cameras stay as arranged; otherwise the plate's camera takes the main place. */
function masterAfterShowing(frame: TripFrame, channel: Channel): Channel | null {
    if (state.composition.mode !== "equal") return channel;
    return frameMasterChannel(frame);
}

async function showMoment(moment: PlateMoment): Promise<void> {
    const { openTripAtContentSec } = await import("../ui/player.js");
    const isSameTrip = state.active?.trip === moment.tripIndex;
    if (!isSameTrip) openTripAtContentSec(moment.tripIndex, moment.contentSec);
    if (!visibleChannels().includes(moment.channel)) setCameraHidden(moment.channel, false);
    if (state.composition.mode !== "equal") makeMainCamera(moment.channel);
    if (isSameTrip) openTripAtContentSec(moment.tripIndex, moment.contentSec);
    revealPlayer();
}

/** On a phone the details sit below the player and the map can cover it. */
function revealPlayer(): void {
    if (isMobileLayout()) {
        const videoView = document.getElementById("mobile-view-video");
        if (videoView && !videoView.closest("[hidden]")) videoView.click();
        else dom.playerWrap.scrollIntoView({ block: "start", behavior: "instant" });
    }
    dom.playerBar.play.focus({ preventScroll: true });
}
