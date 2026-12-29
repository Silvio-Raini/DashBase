/** Thrown when required container environment variables are missing or invalid. */
export class ConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ConfigError";
    }
}

/** Builds a plain-language startup failure for the container log. */
export function missingEnvError(missing: string[], hints: string[]): ConfigError {
    const lines = [
        "DashBase cannot start — environment is incomplete or invalid.",
        "DashBase kann nicht starten — Umgebungsvariablen fehlen oder sind ungültig.",
        "",
        "Missing / Fehlt:",
        ...missing.map((name) => `  - ${name}`),
        "",
        "Set these environment variables for the container, then redeploy.",
        "Diese Umgebungsvariablen für den Container setzen und neu deployen.",
        "",
        ...hints,
    ];
    return new ConfigError(lines.join("\n"));
}
