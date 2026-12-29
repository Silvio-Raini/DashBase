import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

function scrypt(
    password: string,
    salt: Buffer,
    keylen: number,
    options: { N: number; r: number; p: number },
): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scryptCb(password, salt, keylen, options, (err, key) => {
            if (err) reject(err);
            else resolve(key);
        });
    });
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = (await scrypt(password, salt, KEY_LEN, {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
    })) as Buffer;
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4] ?? "", "base64url");
    const expected = Buffer.from(parts[5] ?? "", "base64url");
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    if (salt.length === 0 || expected.length === 0) return false;
    const key = (await scrypt(password, salt, expected.length, { N, r, p })) as Buffer;
    if (key.length !== expected.length) return false;
    return timingSafeEqual(key, expected);
}

export function randomToken(bytes = 32): string {
    return randomBytes(bytes).toString("base64url");
}

export function hashToken(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

export function signShareGrant(secret: string, tokenHash: string, expiresAtMs: number): string {
    const payload = `${tokenHash}.${expiresAtMs}`;
    const sig = createHmac("sha256", secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
}

export function verifyShareGrant(secret: string, value: string, tokenHash: string, nowMs: number): boolean {
    const parts = value.split(".");
    if (parts.length !== 3) return false;
    const [hash, expRaw, sig] = parts;
    if (!hash || !expRaw || !sig || hash !== tokenHash) return false;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < nowMs) return false;
    const expected = createHmac("sha256", secret).update(`${hash}.${expRaw}`).digest("base64url");
    const left = Buffer.from(sig);
    const right = Buffer.from(expected);
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
}
