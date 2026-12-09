/** Thrown when required Docker/Coolify environment variables are missing or invalid. */
export class ConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ConfigError";
    }
}

/** Builds a plain-language startup failure for Coolify logs. */
export function missingEnvError(missing: string[], hints: string[]): ConfigError {
    const lines = [
        "DashBase cannot start — environment is incomplete or invalid.",
        "DashBase kann nicht starten — Umgebungsvariablen fehlen oder sind ungültig.",
        "",
        "Missing / Fehlt:",
        ...missing.map((name) => `  - ${name}`),
        "",
        "Fix in Coolify → Environment Variables (or docker-compose), then redeploy.",
        "In Coolify unter „Environment Variables“ setzen und neu deployen.",
        "",
        ...hints,
    ];
    return new ConfigError(lines.join("\n"));
}
