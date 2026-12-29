import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import { isIP } from "node:net";

// Server half of the WebAuthn ceremonies (https://www.w3.org/TR/webauthn-3/#sctn-rp-operations)
// for passkeys: discoverable credentials, user verification required, no
// attestation. Without attestation the key the browser reports through
// getPublicKey() carries the same trust as the COSE key inside the attestation
// object, so nothing here needs a CBOR parser.

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKUP_STATE = 0x10;
const FLAG_CREDENTIAL_DATA = 0x40;

const EDDSA = -8;
const ES256 = -7;
const RS256 = -257;

/** COSE algorithms offered to authenticators, preferred first. */
export const PASSKEY_ALGORITHMS = [EDDSA, ES256, RS256];

/** Level 3 allows ids of up to 1023 bytes. */
const MAX_CREDENTIAL_ID_BYTES = 1023;

export interface RelyingParty {
    id: string;
    origin: string;
}

/** A malformed, foreign or forged browser response. */
export class PasskeyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PasskeyError";
    }
}

/** Passkeys are bound to a domain, so an instance opened by IP address has no relying party. */
export function relyingParty(publicOrigin: string): RelyingParty | null {
    const url = new URL(publicOrigin);
    if (isIP(url.hostname.replace(/^\[|\]$/g, ""))) return null;
    return { id: url.hostname, origin: url.origin };
}

/** Reads the challenge before it is trusted; the caller must match it with one it issued. */
export function challengeOf(clientDataJSON: string): string {
    const { challenge } = parseClientData(fromBase64Url(clientDataJSON));
    if (typeof challenge !== "string" || !challenge) throw new PasskeyError("missing challenge");
    return challenge;
}

export function verifyRegistration(
    response: {
        id: string;
        clientDataJSON: string;
        authenticatorData: string;
        publicKey: string;
        publicKeyAlgorithm: number;
    },
    party: RelyingParty,
): { publicKey: Uint8Array; algorithm: number; signCount: number } {
    checkClientData(fromBase64Url(response.clientDataJSON), "webauthn.create", party);
    const data = fromBase64Url(response.authenticatorData);
    const { flags, signCount } = checkAuthenticatorData(data, party);
    if (!(flags & FLAG_CREDENTIAL_DATA) || data.length < 55) throw new PasskeyError("missing credential data");
    const idLength = data.readUInt16BE(53);
    const id = data.subarray(55, 55 + idLength);
    if (idLength === 0 || idLength > MAX_CREDENTIAL_ID_BYTES || id.length !== idLength) {
        throw new PasskeyError("invalid credential id");
    }
    if (id.toString("base64url") !== response.id) throw new PasskeyError("credential id mismatch");
    const publicKey = fromBase64Url(response.publicKey);
    importKey(publicKey, response.publicKeyAlgorithm);
    return { publicKey, algorithm: response.publicKeyAlgorithm, signCount };
}

export function verifyAssertion(
    response: { clientDataJSON: string; authenticatorData: string; signature: string },
    credential: { publicKey: Uint8Array; algorithm: number; signCount: number },
    party: RelyingParty,
): { signCount: number } {
    const clientData = fromBase64Url(response.clientDataJSON);
    checkClientData(clientData, "webauthn.get", party);
    const data = fromBase64Url(response.authenticatorData);
    const { signCount } = checkAuthenticatorData(data, party);
    const signed = Buffer.concat([data, createHash("sha256").update(clientData).digest()]);
    const key = importKey(credential.publicKey, credential.algorithm);
    const digest = credential.algorithm === EDDSA ? null : "sha256";
    if (!verify(digest, signed, key, fromBase64Url(response.signature))) throw new PasskeyError("invalid signature");
    // Synced passkeys always report 0. Any other counter must grow, or the key was copied.
    if ((signCount !== 0 || credential.signCount !== 0) && signCount <= credential.signCount) {
        throw new PasskeyError("signature counter did not increase");
    }
    return { signCount };
}

function checkClientData(bytes: Buffer, type: string, party: RelyingParty): void {
    const data = parseClientData(bytes);
    if (data.type !== type) throw new PasskeyError("unexpected ceremony type");
    if (data.origin !== party.origin) throw new PasskeyError("unexpected origin");
    if (data.crossOrigin === true) throw new PasskeyError("cross-origin ceremony");
}

function parseClientData(bytes: Buffer): Record<string, unknown> {
    try {
        const data: unknown = JSON.parse(bytes.toString("utf8"));
        if (data && typeof data === "object") return data as Record<string, unknown>;
    } catch {
        // Reported below, together with valid JSON that is not an object.
    }
    throw new PasskeyError("invalid client data");
}

function checkAuthenticatorData(data: Buffer, party: RelyingParty): { flags: number; signCount: number } {
    if (data.length < 37) throw new PasskeyError("invalid authenticator data");
    const partyHash = createHash("sha256").update(party.id).digest();
    if (!data.subarray(0, 32).equals(partyHash)) throw new PasskeyError("unexpected relying party");
    const flags = data.readUInt8(32);
    if (!(flags & FLAG_USER_PRESENT)) throw new PasskeyError("user not present");
    if (!(flags & FLAG_USER_VERIFIED)) throw new PasskeyError("user not verified");
    if (flags & FLAG_BACKUP_STATE && !(flags & FLAG_BACKUP_ELIGIBLE)) throw new PasskeyError("invalid backup flags");
    return { flags, signCount: data.readUInt32BE(33) };
}

function importKey(spki: Uint8Array, algorithm: number): KeyObject {
    let key: KeyObject;
    try {
        key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
    } catch {
        throw new PasskeyError("invalid public key");
    }
    const { namedCurve, modulusLength = 0 } = key.asymmetricKeyDetails ?? {};
    const matches =
        (algorithm === EDDSA && key.asymmetricKeyType === "ed25519") ||
        (algorithm === ES256 && key.asymmetricKeyType === "ec" && namedCurve === "prime256v1") ||
        (algorithm === RS256 && key.asymmetricKeyType === "rsa" && modulusLength >= 2048);
    if (!matches) throw new PasskeyError("key does not match its algorithm");
    return key;
}

function fromBase64Url(value: string): Buffer {
    return Buffer.from(value, "base64url");
}
