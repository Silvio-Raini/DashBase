// Replaces a lost password from the machine DashBase runs on; there is no reset
// by email. Reads the new password from standard input, so it stays out of the
// shell history and the process list.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { passwordProblem } from "../account-rules.js";
import { hashPassword } from "../crypto.js";
import { createPostgresStore } from "../store/postgres.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("DATABASE_URL is required");

const store = createPostgresStore(databaseUrl);
const operator = await store.findOperator();
if (!operator) fail("no account yet: open DashBase in the browser to create it");

const input = createInterface({ input: process.stdin, output: process.stdout });
const password = await input.question(`new password for ${operator.email}: `);
input.close();
const problem = passwordProblem(password, { email: operator.email, username: operator.username ?? "" });
if (problem) fail(problem);

await store.updateUser(operator.id, { passwordHash: await hashPassword(password) });
// No session has this id, so every device is signed out.
await store.revokeOtherSessions(operator.id, randomUUID(), new Date().toISOString());
console.log("password changed, all devices signed out");
process.exit(0);

function fail(message: string): never {
    console.error(message);
    process.exit(1);
}
