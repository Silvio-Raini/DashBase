// The hosted editor opens a cloud recording through the same path as a click
// in the trip list. Registered from the app shell so this module does not
// import the player and close a cycle through the editor bridge.

type CloudTripOpener = (tripIdx: number) => Promise<void>;

let opener: CloudTripOpener | null = null;

export function setCloudTripOpener(next: CloudTripOpener | null): void {
    opener = next;
}

export function openCloudTrip(tripIdx: number): Promise<void> {
    return opener ? opener(tripIdx) : Promise.resolve();
}
