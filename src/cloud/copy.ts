export type CloudKey =
    | "product"
    | "login"
    | "email"
    | "password"
    | "name"
    | "submitLogin"
    | "loginEnvHint"
    | "passwordEnvHint"
    | "invalidCredentials"
    | "apiUnreachable"
    | "logout"
    | "dashboard"
    | "library"
    | "editor"
    | "trips"
    | "shares"
    | "settings"
    | "videos"
    | "storage"
    | "tripCount"
    | "favorites"
    | "recent"
    | "emptyLibrary"
    | "drop"
    | "uploading"
    | "processing"
    | "ready"
    | "failed"
    | "openEditor"
    | "share"
    | "download"
    | "downloadOriginal"
    | "downloadCustom"
    | "downloadOriginalNote"
    | "clearTrim"
    | "trimCleared"
    | "remove"
    | "search"
    | "grid"
    | "list"
    | "passwordShare"
    | "expires"
    | "allowDownload"
    | "copyLink"
    | "revoke"
    | "shareOnce"
    | "downloadNotProtection"
    | "viewer"
    | "unlock"
    | "profile"
    | "sessions"
    | "save"
    | "quota"
    | "activity"
    | "backToLibrary"
    | "projects"
    | "noProjects"
    | "rename"
    | "cloudOpen"
    | "projectSaved"
    | "error"
    | "noTrips"
    | "createTrip"
    | "notes"
    | "collections"
    | "newCollection"
    | "addToPlaylist"
    | "removeFromPlaylist"
    | "allVideos"
    | "playlistName"
    | "emptyPlaylist"
    | "noPlaylists"
    | "selectPlaylist"
    | "pending"
    | "map"
    | "approve"
    | "description"
    | "keywords"
    | "descriptionRequired"
    | "uploadFiles"
    | "uploadFolder"
    | "uploadTrayProgress"
    | "uploadTrayFinished"
    | "uploadTrayFinishedWithErrors"
    | "uploadTrayQueued"
    | "uploadTrayCollapse"
    | "uploadTrayExpand"
    | "uploadTrayRetry"
    | "waitingForUploads"
    | "partUploadFailed"
    | "channelFront"
    | "channelRear"
    | "channelInterior"
    | "channelSide"
    | "emptyPending"
    | "emptyEditorPendingTitle"
    | "emptyEditorPendingHint"
    | "emptyEditorPickTitle"
    | "emptyEditorPickHint"
    | "emptyEditorFailedTitle"
    | "emptyEditorFailedHint"
    | "retryProcessing"
    | "assetNotReady"
    | "assetFailed"
    | "editDetails"
    | "title"
    | "keywordsHint"
    | "saving"
    | "saved"
    | "approved"
    | "close"
    | "openRoute"
    | "unknownDate"
    | "storagePathTitle"
    | "storagePathHint"
    | "storagePathPlaceholder"
    | "storagePathSave"
    | "storagePathCancel"
    | "storagePathLabel"
    | "storagePathRequired"
    | "storagePathMissing"
    | "storagePathNotDirectory"
    | "storagePathNotWritable"
    | "storagePathInvalid"
    | "storagePathRestartHint"
    | "storagePathMigrateNotice"
    | "storagePathMigrating"
    | "storagePathMigratingTitle"
    | "storagePathMigrated"
    | "storagePathMigratedTitle"
    | "storagePathMigrateDone"
    | "storagePathNested"
    | "storagePathMigrateFailed"
    | "storagePathHelpSummary"
    | "storagePathHelpIntro"
    | "storagePathHelpLocal"
    | "storagePathHelpNasWindows"
    | "storagePathHelpNasLinux"
    | "storagePathHelpUnas"
    | "storagePathHelpResult"
    | "storagePathHelpWhere"
    | "visibility"
    | "visibilityPrivate"
    | "visibilityUnlisted"
    | "visibilityPublic"
    | "visibilityUnlistedHint"
    | "copyPublicLink"
    | "publicLinkCopied"
    | "publicGallery"
    | "publicPlaylists"
    | "publicEmpty"
    | "publicSignIn"
    | "publicBack"
    | "publicOpenPlaylist"
    | "publicNotFound";

const en: Record<CloudKey, string> = {
    product: "DashBase",
    login: "Sign in",
    email: "Email",
    password: "Password",
    name: "Name",
    submitLogin: "Sign in",
    loginEnvHint: "Use the email and password from DASHBASE_ADMIN_EMAIL and DASHBASE_ADMIN_PASSWORD.",
    passwordEnvHint: "Change the password by updating DASHBASE_ADMIN_PASSWORD and restarting the app.",
    invalidCredentials: "Wrong email or password. Check DASHBASE_ADMIN_EMAIL and DASHBASE_ADMIN_PASSWORD.",
    apiUnreachable: "API is not running. Start it with DASHBASE_ADMIN_EMAIL and DASHBASE_ADMIN_PASSWORD set.",
    logout: "Sign out",
    dashboard: "Overview",
    library: "Library",
    editor: "Editor",
    trips: "Trips",
    shares: "Sharing",
    settings: "Settings",
    videos: "Videos",
    storage: "Storage",
    tripCount: "Trips",
    favorites: "Favorites",
    recent: "Recent recordings",
    emptyLibrary: "No approved recordings yet.",
    drop: "Drop files or choose them",
    pending: "Pending",
    map: "Map",
    approve: "Approve",
    description: "Description",
    keywords: "Keywords",
    descriptionRequired: "A description is required.",
    uploadFiles: "Upload files",
    uploadFolder: "Upload folder",
    uploadTrayProgress: "Uploading {done}/{total}",
    uploadTrayFinished: "Upload finished",
    uploadTrayFinishedWithErrors: "Upload finished with errors",
    uploadTrayQueued: "Waiting",
    uploadTrayCollapse: "Collapse uploads",
    uploadTrayExpand: "Expand uploads",
    uploadTrayRetry: "Retry",
    waitingForUploads: "Waiting for uploads to finish…",
    partUploadFailed: "Upload interrupted. Retry to continue from the last part.",
    channelFront: "Front",
    channelRear: "Rear",
    channelInterior: "Interior",
    channelSide: "Side",
    emptyPending: "Nothing is waiting for review.",
    emptyEditorFailedTitle: "Processing failed",
    emptyEditorFailedHint:
        "Select a failed recording on the left, then try again. Check storage path if files were moved.",
    retryProcessing: "Try again",
    assetNotReady: "This recording is not ready yet.",
    assetFailed: "Processing failed",
    emptyEditorPendingTitle: "Nothing waiting for review",
    emptyEditorPendingHint:
        "New uploads show up here first. Open the library for approved recordings, or upload more from there.",
    emptyEditorPickTitle: "Choose a recording",
    emptyEditorPickHint: "Pick a clip on the left to review it here, trim if needed, then approve it.",
    editDetails: "Edit details",
    title: "Title",
    keywordsHint: "Keywords, separated by commas",
    saving: "Saving…",
    saved: "Saved",
    approved: "Approved",
    close: "Close",
    openRoute: "Click a route to open its video",
    unknownDate: "No date",
    storagePathTitle: "Choose storage location",
    storagePathHint:
        "A local default folder is used until you change it. To use another disk or a NAS, enter that folder path on the computer that runs DashBase.",
    storagePathPlaceholder: "D:\\DashBaseVideos",
    storagePathSave: "Use this path",
    storagePathCancel: "Cancel",
    storagePathLabel: "Storage folder path",
    storagePathRequired: "Set a storage path before uploading.",
    storagePathMissing:
        "That folder was not found on the DashBase computer. Check the path or create the folder first.",
    storagePathNotDirectory: "That path is not a folder.",
    storagePathNotWritable: "DashBase cannot write to that folder. Check permissions or pick another folder.",
    storagePathInvalid: "Enter a folder path.",
    storagePathRestartHint:
        "Connect the NAS or create the folder on the DashBase computer first, then paste the path here.",
    storagePathMigrateNotice:
        "If you choose a different folder, all videos are moved there. That transfer is required — nothing stays at the old location.",
    storagePathMigrating: "Moving all videos to the new folder…",
    storagePathMigratingTitle: "Moving videos",
    storagePathMigrated: "All videos were moved to the new folder.",
    storagePathMigratedTitle: "Transfer complete",
    storagePathMigrateDone: "Got it",
    storagePathNested: "The new folder cannot be inside the current storage folder, or the other way around.",
    storagePathMigrateFailed: "Could not move the videos to the new folder. The previous path is unchanged.",
    storagePathHelpSummary: "How do I find the path?",
    storagePathHelpIntro:
        "Fresh installs start with a local folder (data/dashbase-objects on the DashBase computer). Change it here when you want another disk or a NAS. The path is never taken from the phone or browser.",
    storagePathHelpLocal:
        "Same computer as DashBase: keep the default, or create another folder and paste its full path. Windows example: D:\\DashBaseVideos. Linux or macOS example: /home/you/dashbase-videos.",
    storagePathHelpNasWindows:
        "NAS on Windows: in Explorer connect the share as a network drive (for example Z:). Open the folder you want, copy the path from the address bar, and paste it here — such as Z:\\Dashcam.",
    storagePathHelpNasLinux:
        "NAS on Linux: mount the share first (NFS or SMB), then paste the mount path — such as /mnt/unas/dashbase or /media/nas/videos.",
    storagePathHelpUnas:
        "UniFi UNAS: create a shared folder in UniFi Drive, mount that share on the DashBase computer, then enter the mount path here. The UNAS app itself does not give DashBase a storage path.",
    storagePathHelpResult: "Recordings are stored in an objects folder inside the path you enter.",
    storagePathHelpWhere:
        "Tip: on Windows, Shift+right-click a folder and choose “Copy as path”. On Linux, use pwd inside the folder in a terminal.",
    visibility: "Visibility",
    visibilityPrivate: "Private",
    visibilityUnlisted: "Link only",
    visibilityPublic: "Public",
    visibilityUnlistedHint: "Not listed on the public page. Anyone with the link can open it.",
    copyPublicLink: "Copy link",
    publicLinkCopied: "Link copied",
    publicGallery: "Public recordings",
    publicPlaylists: "Playlists",
    publicEmpty: "No public recordings yet.",
    publicSignIn: "Sign in",
    publicBack: "Back",
    publicOpenPlaylist: "Open playlist",
    publicNotFound: "This recording is not available.",
    uploading: "Uploading",
    processing: "Processing",
    ready: "Ready",
    failed: "Failed",
    openEditor: "Open in editor",
    share: "Share",
    download: "Download",
    downloadOriginal: "Original",
    downloadCustom: "Custom",
    downloadOriginalNote: "Downloads the approved cut at its original quality.",
    clearTrim: "Remove cut",
    trimCleared: "The cut is gone. The whole recording shows everywhere again.",
    remove: "Delete",
    search: "Search recordings",
    grid: "Grid",
    list: "List",
    passwordShare: "Password, optional",
    expires: "Expiry, optional",
    allowDownload: "Show a download button",
    copyLink: "Copy link",
    revoke: "Revoke",
    shareOnce: "Copy this link now. It is not shown again.",
    downloadNotProtection:
        "Hiding the download button is not copy protection. Playback still sends the video to the browser.",
    viewer: "Shared recording",
    unlock: "Unlock",
    profile: "Profile",
    sessions: "Sessions",
    save: "Save",
    quota: "Used",
    activity: "Activity",
    backToLibrary: "Back to library",
    projects: "Projects",
    noProjects: "No editor projects yet. Open a recording and it is stored with your account.",
    rename: "Rename",
    cloudOpen: "Opening cloud recordings",
    projectSaved: "Project saved",
    error: "Something went wrong",
    noTrips: "No trips yet. Open recordings in the editor and a trip can be saved from there.",
    createTrip: "Save trip",
    notes: "Notes",
    collections: "Playlists",
    newCollection: "New playlist",
    addToPlaylist: "Playlists",
    removeFromPlaylist: "Remove from playlist",
    allVideos: "All videos",
    playlistName: "Playlist name",
    emptyPlaylist: "This playlist is empty.",
    noPlaylists: "No playlists yet. Create one to group recordings.",
    selectPlaylist: "Choose a playlist to see its videos.",
};

const de: Record<CloudKey, string> = {
    product: "DashBase",
    login: "Anmelden",
    email: "E-Mail",
    password: "Passwort",
    name: "Name",
    submitLogin: "Anmelden",
    loginEnvHint: "E-Mail und Passwort aus DASHBASE_ADMIN_EMAIL und DASHBASE_ADMIN_PASSWORD verwenden.",
    passwordEnvHint: "Passwort ändern: DASHBASE_ADMIN_PASSWORD setzen und die App neu starten.",
    invalidCredentials: "E-Mail oder Passwort falsch. DASHBASE_ADMIN_EMAIL und DASHBASE_ADMIN_PASSWORD prüfen.",
    apiUnreachable: "API läuft nicht. Mit DASHBASE_ADMIN_EMAIL und DASHBASE_ADMIN_PASSWORD starten.",
    logout: "Abmelden",
    dashboard: "Übersicht",
    library: "Mediathek",
    editor: "Editor",
    trips: "Fahrten",
    shares: "Teilen",
    settings: "Einstellungen",
    videos: "Videos",
    storage: "Speicher",
    tripCount: "Fahrten",
    favorites: "Favoriten",
    recent: "Neueste Aufnahmen",
    emptyLibrary: "Noch keine freigegebenen Aufnahmen.",
    drop: "Dateien ablegen oder auswählen",
    pending: "Ausstehend",
    map: "Karte",
    approve: "Freischalten",
    description: "Beschreibung",
    keywords: "Schlagwörter",
    descriptionRequired: "Eine Beschreibung ist nötig.",
    uploadFiles: "Dateien hochladen",
    uploadFolder: "Ordner hochladen",
    uploadTrayProgress: "Upload {done}/{total}",
    uploadTrayFinished: "Upload fertig",
    uploadTrayFinishedWithErrors: "Upload mit Fehlern fertig",
    uploadTrayQueued: "Wartend",
    uploadTrayCollapse: "Uploads einklappen",
    uploadTrayExpand: "Uploads ausklappen",
    uploadTrayRetry: "Erneut versuchen",
    waitingForUploads: "Warte, bis die Uploads fertig sind…",
    partUploadFailed: "Upload unterbrochen. Erneut versuchen setzt am letzten Teil fort.",
    channelFront: "Vorderansicht",
    channelRear: "Heckansicht",
    channelInterior: "Innenansicht",
    channelSide: "Seitenansicht",
    emptyPending: "Nichts wartet auf Freigabe.",
    emptyEditorFailedTitle: "Verarbeitung fehlgeschlagen",
    emptyEditorFailedHint:
        "Links eine fehlgeschlagene Aufnahme wählen und erneut versuchen. Nach einem Ordnerwechsel den Speicherpfad prüfen.",
    retryProcessing: "Erneut versuchen",
    assetNotReady: "Diese Aufnahme ist noch nicht bereit.",
    assetFailed: "Verarbeitung fehlgeschlagen",
    emptyEditorPendingTitle: "Nichts wartet auf Freigabe",
    emptyEditorPendingHint:
        "Neue Uploads erscheinen zuerst hier. Freigegebene Aufnahmen findest du in der Mediathek — dort kannst du auch weitere hochladen.",
    emptyEditorPickTitle: "Aufnahme wählen",
    emptyEditorPickHint: "Wähle links eine Aufnahme, prüfe sie hier, schneide bei Bedarf und schalte sie frei.",
    editDetails: "Angaben bearbeiten",
    title: "Titel",
    keywordsHint: "Schlagwörter, mit Komma getrennt",
    saving: "Wird gespeichert…",
    saved: "Gespeichert",
    approved: "Freigegeben",
    close: "Schließen",
    openRoute: "Klick auf eine Route öffnet das Video",
    unknownDate: "Ohne Datum",
    storagePathTitle: "Speicherort wählen",
    storagePathHint:
        "Bis du etwas anderes wählst, nutzt DashBase einen lokalen Standardordner. Für eine andere Festplatte oder ein NAS den Ordnerpfad auf dem DashBase-Rechner eintragen.",
    storagePathPlaceholder: "D:\\DashBaseVideos",
    storagePathSave: "Diesen Pfad verwenden",
    storagePathCancel: "Abbrechen",
    storagePathLabel: "Pfad zum Speicherordner",
    storagePathRequired: "Vor dem Upload einen Speicherpfad setzen.",
    storagePathMissing:
        "Dieser Ordner wurde auf dem DashBase-Rechner nicht gefunden. Pfad prüfen oder Ordner zuerst anlegen.",
    storagePathNotDirectory: "Dieser Pfad ist kein Ordner.",
    storagePathNotWritable: "In diesen Ordner kann DashBase nicht schreiben. Rechte prüfen oder anderen Ordner wählen.",
    storagePathInvalid: "Einen Ordnerpfad eingeben.",
    storagePathRestartHint:
        "NAS zuerst verbinden oder Ordner auf dem DashBase-Rechner anlegen, danach den Pfad hier einfügen.",
    storagePathMigrateNotice:
        "Wenn du einen anderen Ordner wählst, werden alle Videos dorthin übertragen. Das ist Pflicht — am bisherigen Ort bleibt nichts liegen.",
    storagePathMigrating: "Alle Videos werden in den neuen Ordner übertragen…",
    storagePathMigratingTitle: "Videos werden übertragen",
    storagePathMigrated: "Alle Videos wurden in den neuen Ordner übertragen.",
    storagePathMigratedTitle: "Übertragung abgeschlossen",
    storagePathMigrateDone: "Verstanden",
    storagePathNested: "Der neue Ordner darf nicht im bisherigen Speicherordner liegen — und umgekehrt auch nicht.",
    storagePathMigrateFailed: "Die Videos konnten nicht übertragen werden. Der bisherige Pfad bleibt unverändert.",
    storagePathHelpSummary: "Wie finde ich den Pfad?",
    storagePathHelpIntro:
        "Neue Installationen starten mit einem lokalen Ordner (data/dashbase-objects auf dem DashBase-Rechner). Hier ändern, wenn eine andere Festplatte oder ein NAS genutzt werden soll. Der Pfad kommt nie vom Handy oder Browser.",
    storagePathHelpLocal:
        "Gleicher Rechner wie DashBase: Standard behalten oder anderen Ordner anlegen und den vollständigen Pfad einfügen. Windows-Beispiel: D:\\DashBaseVideos. Linux/macOS-Beispiel: /home/du/dashbase-videos.",
    storagePathHelpNasWindows:
        "NAS unter Windows: In Explorer die Freigabe als Netzlaufwerk verbinden (z. B. Z:). Ordner öffnen, Pfad aus der Adressleiste kopieren und hier einfügen — etwa Z:\\Dashcam.",
    storagePathHelpNasLinux:
        "NAS unter Linux: Freigabe zuerst einhängen (NFS oder SMB), dann den Mount-Pfad einfügen — etwa /mnt/unas/dashbase oder /media/nas/videos.",
    storagePathHelpUnas:
        "UniFi UNAS: In UniFi Drive einen freigegebenen Ordner anlegen, diesen Share auf dem DashBase-Rechner einhängen, danach den Mount-Pfad hier eintragen. Die UNAS-Oberfläche liefert DashBase keinen Speicherpfad.",
    storagePathHelpResult: "Die Aufnahmen liegen im Unterordner objects innerhalb des gewählten Pfads.",
    storagePathHelpWhere:
        "Tipp: Unter Windows Ordner mit Shift+Rechtsklick → „Als Pfad kopieren“. Unter Linux im Ordner im Terminal pwd nutzen.",
    visibility: "Sichtbarkeit",
    visibilityPrivate: "Privat",
    visibilityUnlisted: "Nur per Link",
    visibilityPublic: "Öffentlich",
    visibilityUnlistedHint: "Erscheint nicht auf der öffentlichen Seite. Wer den Link hat, kann öffnen.",
    copyPublicLink: "Link kopieren",
    publicLinkCopied: "Link kopiert",
    publicGallery: "Öffentliche Aufnahmen",
    publicPlaylists: "Playlists",
    publicEmpty: "Noch keine öffentlichen Aufnahmen.",
    publicSignIn: "Anmelden",
    publicBack: "Zurück",
    publicOpenPlaylist: "Playlist öffnen",
    publicNotFound: "Diese Aufnahme ist nicht verfügbar.",
    uploading: "Wird hochgeladen",
    processing: "Wird verarbeitet",
    ready: "Bereit",
    failed: "Fehler",
    openEditor: "Im Editor öffnen",
    share: "Teilen",
    download: "Herunterladen",
    downloadOriginal: "Original",
    downloadCustom: "Benutzerdefiniert",
    downloadOriginalNote: "Lädt den freigegebenen Schnitt in Originalqualität herunter.",
    clearTrim: "Schnitt entfernen",
    trimCleared: "Der Schnitt ist entfernt. Überall ist wieder die ganze Aufnahme zu sehen.",
    remove: "Löschen",
    search: "Aufnahmen suchen",
    grid: "Raster",
    list: "Liste",
    passwordShare: "Passwort, optional",
    expires: "Ablauf, optional",
    allowDownload: "Download-Schaltfläche anzeigen",
    copyLink: "Link kopieren",
    revoke: "Widerrufen",
    shareOnce: "Diesen Link jetzt kopieren. Er wird nicht erneut angezeigt.",
    downloadNotProtection:
        "Eine ausgeblendete Download-Schaltfläche ist kein Kopierschutz. Die Wiedergabe überträgt das Video an den Browser.",
    viewer: "Geteilte Aufnahme",
    unlock: "Freischalten",
    profile: "Profil",
    sessions: "Sitzungen",
    save: "Speichern",
    quota: "Belegt",
    activity: "Aktivität",
    backToLibrary: "Zur Mediathek",
    projects: "Projekte",
    noProjects: "Noch keine Editor-Projekte. Eine Aufnahme öffnen, dann liegt das Projekt im Konto.",
    rename: "Umbenennen",
    cloudOpen: "Cloud-Aufnahmen werden geöffnet",
    projectSaved: "Projekt gespeichert",
    error: "Das hat nicht geklappt",
    noTrips: "Noch keine Fahrten. Aufnahmen im Editor öffnen, danach lässt sich die Fahrt speichern.",
    createTrip: "Fahrt speichern",
    notes: "Notizen",
    collections: "Playlists",
    newCollection: "Neue Playlist",
    addToPlaylist: "Playlists",
    removeFromPlaylist: "Aus Playlist entfernen",
    allVideos: "Alle Videos",
    playlistName: "Name der Playlist",
    emptyPlaylist: "Diese Playlist ist leer.",
    noPlaylists: "Noch keine Playlists. Lege eine an, um Aufnahmen zu gruppieren.",
    selectPlaylist: "Wähle eine Playlist, um ihre Videos zu sehen.",
};

export function cloudLang(): "de" | "en" {
    const page = document.documentElement.lang.toLowerCase();
    if (page.startsWith("de")) return "de";
    if (page.startsWith("en")) return "en";
    const stored = localStorage.getItem("dashbase-lang");
    if (stored === "de" || stored === "en") return stored;
    return navigator.language.toLowerCase().startsWith("de") ? "de" : "en";
}

export function ct(key: CloudKey): string {
    return (cloudLang() === "de" ? de : en)[key];
}

/** Localized camera angle label for library / pending cards. */
export function channelLabel(channel: string | null | undefined): string | null {
    switch (channel) {
        case "front":
            return ct("channelFront");
        case "rear":
            return ct("channelRear");
        case "interior":
            return ct("channelInterior");
        case "side":
            return ct("channelSide");
        default:
            return channel?.trim() ? channel : null;
    }
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit] ?? "TB"}`;
}
