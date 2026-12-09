import { randomUUID } from "node:crypto";
import { hashPassword } from "./crypto.js";
import type { Env } from "./env.js";
import type { Store } from "./store/types.js";

/** Ensures the single operator row exists and matches the env password hash. */
export async function ensureAdminUser(store: Store, env: Env, now = new Date()): Promise<void> {
    const at = now.toISOString();
    const passwordHash = await hashPassword(env.adminPassword);
    const existing = await store.findUserByEmail(env.adminEmail);
    if (!existing) {
        const user = await store.insertUser({
            id: randomUUID(),
            email: env.adminEmail,
            passwordHash,
            displayName: env.adminDisplayName,
            createdAt: at,
        });
        await store.markUserVerified(user.id, at);
        console.log(`admin user ready: ${env.adminEmail}`);
        return;
    }
    await store.updateUserPassword(existing.id, passwordHash);
    if (!existing.emailVerifiedAt) await store.markUserVerified(existing.id, at);
    if (existing.displayName !== env.adminDisplayName) {
        await store.updateUserProfile(existing.id, env.adminDisplayName);
    }
    console.log(`admin user ready: ${env.adminEmail}`);
}
