// Recording clock from the dashcam filename. Same techniques as the editor.

export async function recordingTimeFromFilename(filename: string): Promise<Date | null> {
    const matcher = await loadMatcher();
    const file = new File([], filename);
    return matcher.matchFilenameTime({ file, relativePath: filename }).value;
}

async function loadMatcher() {
    const specifier = new URL("../../src/parsers/filename/index.ts", import.meta.url).href;
    return (await import(specifier)) as {
        matchFilenameTime(file: { file: File; relativePath: string }): { value: Date | null };
    };
}
