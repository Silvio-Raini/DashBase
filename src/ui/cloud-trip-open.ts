// The hosted editor opens a cloud recording through the same path as a click
// in the trip list. Registered from the app shell so this module does not
// import the player and close a cycle through the editor bridge.

type CloudTripOpener = (tripIdx: number) => Promise<void>;
type CloudTripSeeker = (contentSec: number) => void;

let opener: CloudTripOpener | null = null;
let seeker: CloudTripSeeker | null = null;

export function setCloudTripOpener(next: CloudTripOpener | null): void {
    opener = next;
}

export function setCloudTripSeeker(next: CloudTripSeeker | null): void {
    seeker = next;
}

export function openCloudTrip(tripIdx: number): Promise<void> {
    return opener ? opener(tripIdx) : Promise.resolve();
}

/** Moves the already opened trip. No-op until the app shell registers the player. */
export function seekCloudTrip(contentSec: number): void {
    seeker?.(contentSec);
}
