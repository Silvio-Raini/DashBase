/** JPEG posters live next to the recording as `<storageKey>.poster.jpg`. */
export const MAX_POSTER_BYTES = 2 * 1024 * 1024;

export function posterStorageKeyFor(asset: { storageKey: string; posterStorageKey: string | null }): string {
    return asset.posterStorageKey ?? `${asset.storageKey}.poster.jpg`;
}

/** True when the bytes start with a JPEG SOI marker. */
export function isJpeg(bytes: Uint8Array): boolean {
    return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
