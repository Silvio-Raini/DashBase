import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { hashPassword } from "./crypto.js";
import type { Deps } from "./deps.js";
import { DEV_COOKIE_SECRET, type Env } from "./env.js";
import { resetRateLimits } from "./http.js";
import { createMemoryStore } from "./store/memory.js";
import { relyingParty } from "./webauthn.js";

const ORIGIN = "https://dash.example.com";
const EMAIL = "driver@example.com";
const PASSWORD = "a fresh password ";
const SETUP = { email: EMAIL, username: "driver", password: PASSWORD };

interface Instance {
    deps: Deps;
    call: (method: string, path: string, body?: unknown, cookie?: string) => Promise<Response>;
    signIn: (login: string, password: string) => Promise<string>;
}

function instance(): Instance {
    const deps = {
        env: {
            publicOrigin: ORIGIN,
            cookieSecret: DEV_COOKIE_SECRET,
            sessionTtlSec: 3600,
        } as Env,
        store: createMemoryStore(),
        now: () => new Date("2026-06-01T12:00:00.000Z"),
    } as Deps;
    const app = createApp(deps);
    const call: Instance["call"] = async (method, path, body, cookie = "") =>
        app.request(path, {
            method,
            headers: { origin: ORIGIN, "content-type": "application/json", cookie },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    return {
        deps,
        call,
        signIn: async (login, password) => {
            const response = await call("POST", "/api/auth/login", { login, password });
            expect(response.status, `sign in as ${login}`).toBe(200);
            return cookieOf(response);
        },
    };
}

/** An instance whose account exists, with a signed-in session. */
async function readyInstance(): Promise<Instance & { cookie: string }> {
    const app = instance();
    const setup = await app.call("POST", "/api/setup", SETUP);
    expect(setup.status).toBe(200);
    return { ...app, cookie: cookieOf(setup) };
}

function cookieOf(response: Response): string {
    return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function errorOf(response: Response): Promise<string> {
    return ((await response.json()) as { error: string }).error;
}

beforeEach(() => resetRateLimits());

describe("first visit", () => {
    it("answers nothing but the setup until the account exists", async () => {
        const { call } = instance();
        for (const [method, path] of [
            ["GET", "/api/public/gallery"],
            ["GET", "/api/me"],
            ["GET", "/api/assets"],
            ["POST", "/api/auth/login"],
            ["POST", "/api/auth/passkey/options"],
        ] as const) {
            const blocked = await call(method, path, method === "GET" ? undefined : {});
            expect(blocked.status, path).toBe(403);
            expect(await errorOf(blocked), path).toBe("setup_required");
        }
        expect(await (await call("GET", "/api/setup")).json()).toEqual({ isRequired: true });
        const known = await call("POST", "/api/auth/login", { login: "dashbase", password: "dashbase" });
        expect(await errorOf(known)).toBe("setup_required");
    });

    it("creates the account the visitor chose and signs it in", async () => {
        const { call, signIn } = instance();
        const setup = await call("POST", "/api/setup", { ...SETUP, email: "Driver@Example.com", username: "Driver" });
        expect(setup.status).toBe(200);
        const cookie = cookieOf(setup);
        const me = await (await call("GET", "/api/me", undefined, cookie)).json();
        expect(me).toMatchObject({ email: EMAIL, username: "driver", displayName: "driver" });
        expect((await call("GET", "/api/assets", undefined, cookie)).status).toBe(200);
        expect(await (await call("GET", "/api/setup")).json()).toEqual({ isRequired: false });
        await signIn("driver", PASSWORD);
        await signIn(EMAIL.toUpperCase(), PASSWORD);
    });

    it("rejects incomplete and well-known values", async () => {
        const { deps, call } = instance();
        for (const [change, code] of [
            [{ email: "driver" }, "invalid_email"],
            [{ email: undefined }, "invalid_email"],
            [{ username: "" }, "invalid_username"],
            [{ username: "a@b.example" }, "invalid_username"],
            [{ password: "short" }, "password_too_short"],
            [{ password: "DashBase" }, "password_too_easy"],
            [{ password: "changeme-admin" }, "password_too_easy"],
            [{ password: EMAIL }, "password_too_easy"],
        ] as const) {
            expect(await errorOf(await call("POST", "/api/setup", { ...SETUP, ...change })), code).toBe(code);
        }
        expect(await deps.store.findOperator()).toBeNull();
    });

    it("lets only one visitor create the account", async () => {
        const { call } = instance();
        const other = { email: "other@example.com", username: "other", password: "another password" };
        const answers = await Promise.all([call("POST", "/api/setup", SETUP), call("POST", "/api/setup", other)]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
        const late = await call("POST", "/api/setup", other);
        expect(await errorOf(late)).toBe("setup_done");
        expect(late.headers.get("set-cookie")).toBeNull();
    });

    it("sends passkey options along, so the browser can ask right away", async () => {
        const app = instance();
        const setup = await app.call("POST", "/api/setup", SETUP);
        const { passkey } = (await setup.json()) as { passkey: CreationOptions };
        const device = new Authenticator();
        const saved = await app.call("POST", "/api/me/passkeys", device.register(passkey.challenge), cookieOf(setup));
        expect(saved.status).toBe(200);
        const assertion = device.signIn(await loginChallenge(app), passkey.user.id);
        expect((await app.call("POST", "/api/auth/passkey", assertion)).status).toBe(200);
    });
});

describe("account from an earlier release", () => {
    async function upgraded(password: string): Promise<Instance> {
        const app = instance();
        const seed = { username: null, passwordHash: await hashPassword(password), displayName: "Admin" };
        const createdAt = "2026-01-01T00:00:00.000Z";
        await app.deps.store.insertUser({ ...seed, id: "kept", email: EMAIL, isOperator: true, createdAt });
        const left = { ...seed, id: "left", email: "left@example.com", isOperator: false, createdAt };
        await app.deps.store.insertUser(left);
        return app;
    }

    it("signs in as before and needs no setup", async () => {
        const { call, signIn } = await upgraded(PASSWORD);
        const cookie = await signIn(EMAIL, PASSWORD);
        const me = await (await call("GET", "/api/me", undefined, cookie)).json();
        expect(me).toMatchObject({ id: "kept", email: EMAIL, username: null, displayName: "Admin" });
        expect(await errorOf(await call("POST", "/api/setup", SETUP))).toBe("setup_done");
        for (const login of ["left@example.com", "dashbase", ""]) {
            expect((await call("POST", "/api/auth/login", { login, password: PASSWORD })).status, login).toBe(401);
        }
        const change = { username: "driver", currentPassword: PASSWORD };
        expect((await call("PATCH", "/api/me", change, cookie)).status).toBe(200);
        await signIn("driver", PASSWORD);
    });

    it("refuses a password that earlier guides printed", async () => {
        const { call } = await upgraded("changeme-admin");
        const login = await call("POST", "/api/auth/login", { login: EMAIL, password: "changeme-admin" });
        expect(login.status).toBe(401);
        expect(await errorOf(login)).toBe("password_published");
    });
});

describe("account settings", () => {
    it("changes the name without a password, email and username only with it", async () => {
        const { call, cookie, signIn } = await readyInstance();
        expect((await call("PATCH", "/api/me", { displayName: "Driver" }, cookie)).status).toBe(200);
        const change = { email: "New@example.com", username: "Road.Runner" };
        const denied = await call("PATCH", "/api/me", { ...change, currentPassword: "wrong" }, cookie);
        expect(denied.status).toBe(403);
        expect(await errorOf(denied)).toBe("wrong_password");
        const saved = await call("PATCH", "/api/me", { ...change, currentPassword: PASSWORD }, cookie);
        expect(saved.status).toBe(200);
        const me = await (await call("GET", "/api/me", undefined, cookie)).json();
        expect(me).toMatchObject({ email: "new@example.com", username: "road.runner", displayName: "Driver" });
        await signIn("road.runner", PASSWORD);
        await signIn("new@example.com", PASSWORD);
        expect((await call("POST", "/api/auth/login", { login: EMAIL, password: PASSWORD })).status).toBe(401);
    });

    it("rejects invalid and taken values", async () => {
        const { deps, call, cookie } = await readyInstance();
        await deps.store.insertUser({
            id: "other",
            email: "other@example.com",
            username: null,
            isOperator: false,
            passwordHash: "x",
            displayName: "",
            createdAt: "2026-01-01T00:00:00.000Z",
        });
        for (const [body, code] of [
            [{ email: "" }, "invalid_email"],
            [{ username: "a@b.example" }, "invalid_username"],
            [{ displayName: " " }, "invalid_name"],
            [{ email: "other@example.com", currentPassword: PASSWORD }, "email_taken"],
        ] as const) {
            expect(await errorOf(await call("PATCH", "/api/me", body, cookie))).toBe(code);
        }
    });

    it("changes the password and signs out other sessions", async () => {
        const { call, cookie, signIn } = await readyInstance();
        const other = await signIn(EMAIL, PASSWORD);
        const newPassword = "another password";
        const denied = await call("POST", "/api/me/password", { currentPassword: "wrong", newPassword }, cookie);
        expect(await errorOf(denied)).toBe("wrong_password");
        const same = { currentPassword: PASSWORD, newPassword: PASSWORD };
        expect(await errorOf(await call("POST", "/api/me/password", same, cookie))).toBe("password_unchanged");
        const saved = await call("POST", "/api/me/password", { currentPassword: PASSWORD, newPassword }, cookie);
        expect(saved.status).toBe(200);
        expect((await call("GET", "/api/me", undefined, cookie)).status).toBe(200);
        expect((await call("GET", "/api/me", undefined, other)).status).toBe(401);
        await signIn("driver", newPassword);
    });

    it("limits password guesses from an open session", async () => {
        const { call, cookie } = await readyInstance();
        const statuses: number[] = [];
        for (let i = 0; i < 11; i += 1) {
            statuses.push((await call("POST", "/api/me/password", { currentPassword: "guess" }, cookie)).status);
        }
        expect(statuses).toEqual([...Array<number>(10).fill(403), 429]);
    });
});

/** Answers ceremonies the way a platform authenticator does. */
class Authenticator {
    readonly id = Buffer.from("synthetic-credential");
    readonly #keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
    signCount = 0;
    flags = 0x05;
    origin = ORIGIN;
    rpId = "dash.example.com";

    register(challenge: string): Record<string, unknown> {
        const length = Buffer.alloc(2);
        length.writeUInt16BE(this.id.length);
        const credentialData = Buffer.concat([Buffer.alloc(16), length, this.id]);
        return {
            id: this.id.toString("base64url"),
            clientDataJSON: this.#clientData("webauthn.create", challenge).toString("base64url"),
            authenticatorData: Buffer.concat([this.#authenticatorData(0x40), credentialData]).toString("base64url"),
            publicKey: this.#keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
            publicKeyAlgorithm: -7,
            transports: ["internal"],
            name: "Phone",
        };
    }

    signIn(challenge: string, userHandle: string, key: KeyObject = this.#keys.privateKey): Record<string, unknown> {
        const clientData = this.#clientData("webauthn.get", challenge);
        const data = this.#authenticatorData(0);
        const signed = Buffer.concat([data, createHash("sha256").update(clientData).digest()]);
        return {
            id: this.id.toString("base64url"),
            clientDataJSON: clientData.toString("base64url"),
            authenticatorData: data.toString("base64url"),
            signature: sign("sha256", signed, key).toString("base64url"),
            userHandle,
        };
    }

    #clientData(type: string, challenge: string): Buffer {
        return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
    }

    #authenticatorData(extraFlags: number): Buffer {
        const data = Buffer.alloc(37);
        createHash("sha256").update(this.rpId).digest().copy(data);
        data.writeUInt8(this.flags | extraFlags, 32);
        data.writeUInt32BE(this.signCount, 33);
        return data;
    }
}

interface CreationOptions {
    challenge: string;
    user: { id: string };
    excludeCredentials: { id: string }[];
}

async function creationOptions(app: Instance, cookie: string): Promise<CreationOptions> {
    const response = await app.call("POST", "/api/me/passkeys/options", { currentPassword: PASSWORD }, cookie);
    expect(response.status).toBe(200);
    return (await response.json()) as CreationOptions;
}

async function loginChallenge(app: Instance): Promise<string> {
    const response = await app.call("POST", "/api/auth/passkey/options", {});
    return ((await response.json()) as { challenge: string }).challenge;
}

describe("passkeys", () => {
    it("registers a passkey and signs in with it", async () => {
        const app = await readyInstance();
        const device = new Authenticator();
        const options = await creationOptions(app, app.cookie);
        const response = device.register(options.challenge);
        expect((await app.call("POST", "/api/me/passkeys", response, app.cookie)).status).toBe(200);
        const replay = await app.call("POST", "/api/me/passkeys", response, app.cookie);
        expect(await errorOf(replay), "used challenge").toBe("passkey_expired");
        const next = await creationOptions(app, app.cookie);
        expect(next.excludeCredentials.map((item) => item.id)).toEqual([device.id.toString("base64url")]);

        const assertion = device.signIn(await loginChallenge(app), options.user.id);
        const login = await app.call("POST", "/api/auth/passkey", assertion);
        expect(login.status).toBe(200);
        expect((await app.call("GET", "/api/assets", undefined, cookieOf(login))).status).toBe(200);
        expect((await app.call("POST", "/api/auth/passkey", assertion)).status, "replayed sign-in").toBe(400);

        const list = await app.call("GET", "/api/me/passkeys", undefined, app.cookie);
        const { passkeys } = (await list.json()) as { passkeys: Record<string, unknown>[] };
        expect(passkeys).toEqual([
            {
                id: device.id.toString("base64url"),
                name: "Phone",
                createdAt: "2026-06-01T12:00:00.000Z",
                lastUsedAt: "2026-06-01T12:00:00.000Z",
            },
        ]);
    });

    it("needs the password to add a passkey", async () => {
        const { call, cookie } = await readyInstance();
        const denied = await call("POST", "/api/me/passkeys/options", { currentPassword: "wrong" }, cookie);
        expect(await errorOf(denied)).toBe("wrong_password");
    });

    it("rejects responses from elsewhere, without verification or with another key", async () => {
        const app = await readyInstance();
        const device = new Authenticator();
        const options = await creationOptions(app, app.cookie);
        await app.call("POST", "/api/me/passkeys", device.register(options.challenge), app.cookie);
        const attempt = async (label: string, change: (device: Authenticator) => void, key?: KeyObject) => {
            resetRateLimits();
            change(device);
            const response = await app.call(
                "POST",
                "/api/auth/passkey",
                device.signIn(await loginChallenge(app), options.user.id, key),
            );
            expect(response.status, label).toBe(401);
            expect(await errorOf(response), label).toBe("passkey_rejected");
            Object.assign(device, { origin: ORIGIN, rpId: "dash.example.com", flags: 0x05, signCount: 0 });
        };
        await attempt("origin", (item) => {
            item.origin = "https://evil.example";
        });
        await attempt("relying party", (item) => {
            item.rpId = "evil.example";
        });
        await attempt("user verification", (item) => {
            item.flags = 0x01;
        });
        await attempt("key", () => {}, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey);
    });

    it("rejects a counter that does not grow", async () => {
        const app = await readyInstance();
        const device = new Authenticator();
        device.signCount = 4;
        const options = await creationOptions(app, app.cookie);
        await app.call("POST", "/api/me/passkeys", device.register(options.challenge), app.cookie);
        const signIn = async () =>
            (await app.call("POST", "/api/auth/passkey", device.signIn(await loginChallenge(app), options.user.id)))
                .status;
        device.signCount = 5;
        expect(await signIn()).toBe(200);
        expect(await signIn()).toBe(401);
    });

    it("refuses a removed passkey", async () => {
        const app = await readyInstance();
        const device = new Authenticator();
        const options = await creationOptions(app, app.cookie);
        await app.call("POST", "/api/me/passkeys", device.register(options.challenge), app.cookie);
        const path = `/api/me/passkeys/${device.id.toString("base64url")}`;
        expect((await app.call("DELETE", path, undefined, app.cookie)).status).toBe(200);
        const login = await app.call(
            "POST",
            "/api/auth/passkey",
            device.signIn(await loginChallenge(app), options.user.id),
        );
        expect(await errorOf(login)).toBe("passkey_unknown");
    });

    it("has no relying party for an instance opened by IP address", () => {
        expect(relyingParty("https://192.168.1.20")).toBeNull();
        expect(relyingParty("http://[::1]:8080")).toBeNull();
        expect(relyingParty("http://localhost:8080")).toEqual({ id: "localhost", origin: "http://localhost:8080" });
    });
});
