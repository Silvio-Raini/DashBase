import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface MailMessage {
    to: string;
    subject: string;
    text: string;
}

export interface Mailer {
    send(message: MailMessage): Promise<void>;
}

/** Local delivery. SMTP is not wired; the message is logged and, when configured, written to disk. */
export function createFileMailer(dir: string | null): Mailer {
    return {
        async send(message) {
            const line = `to=${message.to} subject=${message.subject}\n${message.text}\n`;
            console.log(line);
            if (!dir) return;
            await mkdir(dir, { recursive: true });
            const name = `${Date.now()}-${message.to.replace(/[^a-z0-9@._-]/gi, "_")}.txt`;
            await writeFile(join(dir, name), line, "utf8");
        },
    };
}
