import { ApiError, api } from "./api.js";

// Browser half of passkeys; server/src/webauthn.ts checks the responses.
// PublicKeyCredential.parse*OptionsFromJSON() and toJSON() are missing in
// Safari before 18.4, so the binary fields are converted here.

export interface CreationOptions {
    challenge: string;
    rp: PublicKeyCredentialRpEntity;
    user: { id: string; name: string; displayName: string };
    algorithms: number[];
    timeout: number;
    excludeCredentials: { id: string; transports: string[] }[];
}

/** Newer than the DOM types: lets the password manager drop passkeys the account no longer accepts. */
interface CredentialSignals {
    signalAllAcceptedCredentials?: (accepted: {
        rpId: string;
        userId: string;
        allAcceptedCredentialIds: string[];
    }) => Promise<void>;
}

/** False on plain HTTP as well: browsers expose WebAuthn only in secure contexts. */
export function hasPasskeySupport(): boolean {
    return typeof PublicKeyCredential !== "undefined";
}

export async function addPasskey(name: string, currentPassword: string): Promise<void> {
    await savePasskey(await post<CreationOptions>("/api/me/passkeys/options", { currentPassword }), name);
}

/** Opens the browser's prompt for a new passkey and stores the answer. */
export async function savePasskey(options: CreationOptions, name: string): Promise<void> {
    const credential = await prompt(() =>
        navigator.credentials.create({
            publicKey: {
                challenge: fromBase64Url(options.challenge),
                rp: options.rp,
                user: { ...options.user, id: fromBase64Url(options.user.id) },
                pubKeyCredParams: options.algorithms.map((alg) => ({ type: "public-key", alg })),
                timeout: options.timeout,
                attestation: "none",
                // Discoverable, so signing in needs no username first.
                authenticatorSelection: {
                    residentKey: "required",
                    requireResidentKey: true,
                    userVerification: "required",
                },
                excludeCredentials: options.excludeCredentials.map(({ id, transports }) => ({
                    type: "public-key",
                    id: fromBase64Url(id),
                    transports: transports as AuthenticatorTransport[],
                })),
            },
        }),
    );
    const response = credential.response as AuthenticatorAttestationResponse;
    const publicKey = response.getPublicKey();
    // Null when the browser cannot export the key's algorithm.
    if (!publicKey) throw new ApiError(0, "passkey_rejected");
    await post("/api/me/passkeys", {
        id: toBase64Url(credential.rawId),
        clientDataJSON: toBase64Url(response.clientDataJSON),
        authenticatorData: toBase64Url(response.getAuthenticatorData()),
        publicKey: toBase64Url(publicKey),
        publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
        transports: response.getTransports(),
        name,
    });
}

export async function signInWithPasskey(): Promise<void> {
    const options = await post<{ challenge: string; rpId: string; timeout: number }>("/api/auth/passkey/options", {});
    const credential = await prompt(() =>
        navigator.credentials.get({
            publicKey: {
                challenge: fromBase64Url(options.challenge),
                rpId: options.rpId,
                timeout: options.timeout,
                userVerification: "required",
            },
        }),
    );
    const response = credential.response as AuthenticatorAssertionResponse;
    await post("/api/auth/passkey", {
        id: toBase64Url(credential.rawId),
        clientDataJSON: toBase64Url(response.clientDataJSON),
        authenticatorData: toBase64Url(response.authenticatorData),
        signature: toBase64Url(response.signature),
        userHandle: response.userHandle ? toBase64Url(response.userHandle) : "",
    });
}

/** Best effort: without it a removed passkey stays on offer at the next sign-in and fails there. */
export function reportAcceptedPasskeys(rpId: string, userHandle: string, ids: string[]): void {
    if (!hasPasskeySupport()) return;
    const signals = PublicKeyCredential as unknown as CredentialSignals;
    void signals
        .signalAllAcceptedCredentials?.({ rpId, userId: userHandle, allAcceptedCredentialIds: ids })
        .catch(() => undefined);
}

/** Runs a browser prompt and turns its DOMException into an error code. */
async function prompt(open: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
    try {
        const credential = await open();
        if (credential) return credential as PublicKeyCredential;
    } catch (err) {
        const name = err instanceof DOMException ? err.name : "";
        if (name === "InvalidStateError") throw new ApiError(0, "passkey_exists");
        if (name === "SecurityError") throw new ApiError(0, "passkeys_need_domain");
        if (name !== "NotAllowedError") throw new ApiError(0, "passkey_rejected");
    }
    throw new ApiError(0, "passkey_cancelled");
}

function post<T>(path: string, body: unknown): Promise<T> {
    return api<T>(path, { method: "POST", body: JSON.stringify(body) });
}

function toBase64Url(buffer: ArrayBuffer): string {
    const binary = Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join("");
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}
