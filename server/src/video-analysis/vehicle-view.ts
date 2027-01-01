/** Output order of scripts/export-vehicle-view-model.py. */
export const VIEW_CLASSES = ["front", "rear", "side"] as const;

export interface VehicleView {
    front: number;
    rear: number;
    side: number;
    /** Crops that went into the mean. */
    crops: number;
    /** Per-crop probabilities in `VIEW_CLASSES` order. */
    each: number[][];
}

/** A front this sure, on more than one crop, is the guard for a head that still confuses some rears. */
export const FRONT_SURE = 0.9;
export const REAR_SURE = 0.9;
const MIN_VIEW_CROPS = 2;

/** Mean view of the crops, or null when there is nothing to average. */
export function meanView(views: readonly ArrayLike<number>[]): VehicleView | null {
    if (views.length === 0) return null;
    const mean = (i: number) => views.reduce((sum, view) => sum + view[i]!, 0) / views.length;
    return {
        front: mean(0),
        rear: mean(1),
        side: mean(2),
        crops: views.length,
        each: views.map((view) => [view[0]!, view[1]!, view[2]!]),
    };
}

/**
 * True when several crops agree that the vehicle shows the end that faces
 * the camera. A rear camera looks at the back of a car that has passed, so
 * the facing end is the rear there.
 */
export function showsFacingEnd(view: VehicleView | undefined, facing: "front" | "rear"): boolean {
    if (!view || view.crops < MIN_VIEW_CROPS || view.each.length < MIN_VIEW_CROPS) return false;
    const index = facing === "front" ? 0 : 1;
    const sure = facing === "front" ? FRONT_SURE : REAR_SURE;
    const agreed = view.each.filter((crop) => crop[index]! >= sure).length;
    if (agreed < MIN_VIEW_CROPS) return false;
    return facing === "front"
        ? view.front >= sure && view.front > view.rear
        : view.rear >= sure && view.rear > view.front;
}
