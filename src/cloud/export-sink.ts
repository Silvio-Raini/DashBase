type ExportSink = (blob: Blob, filename: string) => Promise<void>;

let sink: ExportSink | null = null;

export function setDashbaseExportSink(next: ExportSink | null): void {
    sink = next;
}

export function dashbaseExportSink(): ExportSink | null {
    return sink;
}
