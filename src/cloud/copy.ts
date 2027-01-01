import { formatDuration } from "./asset-display.js";

export type CloudKey =
    | "product"
    | "login"
    | "password"
    | "apiUnreachable"
    | "logout"
    | "dashboard"
    | "library"
    | "editor"
    | "trips"
    | "shares"
    | "settings"
    | "videos"
    | "videosOne"
    | "storage"
    | "tripCount"
    | "tripCountOne"
    | "favorites"
    | "emptyLibrary"
    | "emptyLibraryTitle"
    | "emptyLibraryHint"
    | "emptySearchTitle"
    | "emptySearchHint"
    | "emptyMapTitle"
    | "emptyMapHint"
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
    | "sharePasswordWrong"
    | "profile"
    | "sessions"
    | "save"
    | "storageUsed"
    | "uploadedVideos"
    | "averageLength"
    | "totalRecordingTime"
    | "approvedVideos"
    | "withGps"
    | "distanceDriven"
    | "inProcessing"
    | "failedRecordings"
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
    | "emptyPlaylistHint"
    | "noPlaylists"
    | "noPlaylistsTitle"
    | "noPlaylistsHint"
    | "selectPlaylistTitle"
    | "selectPlaylist"
    | "allPlaylists"
    | "playlistKind"
    | "playlistMissingTitle"
    | "playlistMissingHint"
    | "renamePlaylist"
    | "deletePlaylist"
    | "deletePlaylistTitle"
    | "deletePlaylistHint"
    | "totalDuration"
    | "viewLabel"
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
    | "uploadTrayLocal"
    | "uploadTrayLocalHint"
    | "uploadTrayCollapse"
    | "uploadTrayExpand"
    | "uploadTrayRetry"
    | "uploadDuplicate"
    | "processingTrayActive"
    | "processingTrayFinished"
    | "processingTrayFinishedWithErrors"
    | "processingTrayHint"
    | "processingStepsLabel"
    | "processingStepsToggle"
    | "processingStepProbe"
    | "processingStepPoster"
    | "processingStepGps"
    | "processingStepPlayback"
    | "processingStepPlates"
    | "processingStepDistance"
    | "processingStepAnalysis"
    | "processingPartTraffic"
    | "processingStateWaiting"
    | "processingStateRunning"
    | "processingStateRetrying"
    | "processingStateDone"
    | "processingStateDoneIn"
    | "processingStateSkipped"
    | "processingStateNoGps"
    | "processingStateFailed"
    | "processingStatePartlyFailed"
    | "processingWaitingCameras"
    | "processingWaitingUpload"
    | "processingStepFailedNote"
    | "processingFailedSteps"
    | "partUploadFailed"
    | "channelFront"
    | "channelRear"
    | "channelInterior"
    | "channelSide"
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
    | "publicNotFound"
    | "publicPlay"
    | "publicPause"
    | "publicFullscreen"
    | "publicExitFullscreen"
    | "publicSeek"
    | "plates"
    | "searchPlates"
    | "emptyPlatesTitle"
    | "emptyPlatesHint"
    | "emptyPlateSearchTitle"
    | "emptyPlateSearchHint"
    | "allPlates"
    | "plateKind"
    | "plateMissingTitle"
    | "plateMissingHint"
    | "selectPlateTitle"
    | "selectPlate"
    | "unknownCountry"
    | "plateUncertain"
    | "editorPlates"
    | "editorPlatesHint"
    | "emptyEditorPlates"
    | "plateNumber"
    | "plateCountry"
    | "plateCountryHint"
    | "plateCity"
    | "plateConfidence"
    | "savePlate"
    | "addPlate"
    | "restorePlate"
    | "plateCorrected"
    | "plateNumberRequired"
    | "plateOutlines"
    | "editorPlatesLoading"
    | "editorPlatesFailed"
    | "emptyEditorPlatesHint"
    | "editPlate"
    | "jumpToPlate"
    | "plateOutsideCut"
    | "plateNoTime"
    | "plateUncertainShort"
    | "cancelPlateEdit"
    | "addPlateShort"
    | "plateSaveFailed"
    | "plateAddedAt"
    | "plateRestored"
    | "plateMenu"
    | "plateMenuEdit"
    | "deletePlateTitle"
    | "deletePlateBody"
    | "plateDeleted"
    | "plateDeleteFailed"
    | "routePlaces"
    | "platePlaces"
    | "placeCities"
    | "placeCountries"
    | "emptyRoutePlaces"
    | "emptyPlatePlaces"
    | "confirmCancel"
    | "confirmRemove"
    | "deleteRecordingTitle"
    | "deleteRecordingBody"
    | "removeFromPlaylistTitle"
    | "removeFromPlaylistBody"
    | "clearTrimTitle"
    | "clearTrimBody"
    | "revokeSessionTitle"
    | "revokeSessionBody"
    | "analysisDrivableArea"
    | "analysisSolidLines"
    | "analysisSolidLineWarning"
    | "analysisTurnSignals"
    | "analysisLaneChanges"
    | "analysisSignalLeft"
    | "analysisSignalRight"
    | "analysisSignalHazard"
    | "analysisStopLines"
    | "analysisYieldLines"
    | "analysisYieldLineViolation"
    | "analysisConstructionLines"
    | "analysisStopLineTag"
    | "analysisYieldLineTag"
    | "analysisConstructionLineTag";

const en: Record<CloudKey, string> = {
    product: "DashBase",
    login: "Sign in",
    password: "Password",
    apiUnreachable: "Couldn't reach the server. Try again in a moment.",
    logout: "Sign out",
    dashboard: "Overview",
    library: "Library",
    editor: "Editor",
    trips: "Trips",
    shares: "Sharing",
    settings: "Settings",
    videos: "Videos",
    videosOne: "Video",
    storage: "Storage",
    tripCount: "Trips",
    tripCountOne: "Trip",
    favorites: "Favorites",
    emptyLibrary: "No approved recordings yet.",
    emptyLibraryTitle: "No approved recordings yet",
    emptyLibraryHint: "Upload recordings in the library, then approve them under Pending.",
    emptySearchTitle: "No matching recordings",
    emptySearchHint: "Try another word or clear the search.",
    emptyMapTitle: "No routes yet",
    emptyMapHint: "Approved recordings with GPS data show up here as routes.",
    drop: "Drop files or choose them",
    pending: "Pending",
    map: "Map",
    approve: "Approve",
    description: "Description",
    keywords: "Keywords",
    descriptionRequired: "A description is required.",
    uploadFiles: "Upload files",
    uploadFolder: "Upload folder",
    uploadTrayProgress: "Uploading: {done} of {total} done",
    uploadTrayFinished: "Upload finished",
    uploadTrayFinishedWithErrors: "Upload finished with errors",
    uploadTrayQueued: "Waiting",
    uploadTrayLocal: "Local",
    uploadTrayLocalHint: "Connected directly over your local network",
    uploadTrayCollapse: "Collapse uploads",
    uploadTrayExpand: "Expand uploads",
    uploadTrayRetry: "Retry",
    uploadDuplicate: "This video is already in your library.",
    processingTrayActive: "Processing recordings ({name})",
    processingTrayFinished: "Ready for review",
    processingTrayFinishedWithErrors: "Finished with errors",
    processingTrayHint: "Recordings appear under Pending once every step has finished.",
    processingStepsLabel: "Processing steps for {name}",
    processingStepsToggle: "Steps",
    processingStepProbe: "Video details",
    processingStepPoster: "Thumbnail",
    processingStepGps: "GPS track",
    processingStepPlayback: "Playback copy",
    processingStepPlates: "Plates",
    processingStepDistance: "Distance",
    processingStepAnalysis: "Video analysis",
    processingPartTraffic: "Traffic and lanes",
    processingStateWaiting: "Waiting",
    processingStateRunning: "In progress…",
    processingStateRetrying: "Trying again",
    processingStateDone: "Done",
    processingStateDoneIn: "Done · {name} ms",
    processingStateSkipped: "Not needed",
    processingStateNoGps: "No GPS data",
    processingStateFailed: "Failed",
    processingStatePartlyFailed: "Partly failed",
    processingWaitingCameras: "Waiting for the other cameras",
    processingWaitingUpload: "Waiting for related uploads",
    processingStepFailedNote: "You can still review this recording.",
    processingFailedSteps: "Failed: {name}",
    partUploadFailed: "Upload interrupted. Retry to continue from the last part.",
    channelFront: "Front",
    channelRear: "Rear",
    channelInterior: "Interior",
    channelSide: "Side",
    emptyEditorFailedTitle: "Processing failed",
    emptyEditorFailedHint:
        "Select a failed recording on the left, then try again. Check storage path if files were moved.",
    retryProcessing: "Try again",
    assetNotReady: "This recording is not ready yet.",
    assetFailed: "Processing failed",
    emptyEditorPendingTitle: "Nothing waiting for review",
    emptyEditorPendingHint:
        "Finished recordings wait here for review. Open the library for approved recordings, or upload more from there.",
    emptyEditorPickTitle: "Choose a recording",
    emptyEditorPickHint: "Pick a clip on the left to review it here, trim if needed, then approve it.",
    editDetails: "Edit details",
    title: "Title",
    keywordsHint: "Keywords, separated by commas",
    saving: "Saving…",
    saved: "Saved",
    approved: "Approved",
    close: "Close",
    openRoute: "Click a route to open its video at that place",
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
        "The folder must already exist on the DashBase computer. If it is on a network drive, connect that drive first.",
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
        "DashBase starts with a local folder (data/dashbase-objects on the DashBase computer). You can keep it or choose another one here, for example on another disk or a NAS. The path is never taken from the phone or browser.",
    storagePathHelpLocal:
        "Same computer as DashBase: keep the default, or create another folder and paste its full path. Windows example: D:\\DashBaseVideos. Linux or macOS example: /home/you/dashbase-videos.",
    storagePathHelpNasWindows:
        "Optional, NAS on Windows: in Explorer connect the share as a network drive (for example Z:). Open the folder you want, copy the path from the address bar, and paste it here — such as Z:\\Dashcam.",
    storagePathHelpNasLinux:
        "Optional, NAS on Linux: mount the share first (NFS or SMB), then paste the mount path — such as /mnt/nas/dashbase or /media/nas/videos.",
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
    publicEmpty: "No public recordings yet",
    publicSignIn: "Sign in",
    publicBack: "Back",
    publicOpenPlaylist: "Open playlist",
    publicNotFound: "This recording is not available.",
    publicPlay: "Play",
    publicPause: "Pause",
    publicFullscreen: "Full screen",
    publicExitFullscreen: "Exit full screen",
    publicSeek: "Playback position",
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
    sharePasswordWrong: "Wrong password. Check it and try again.",
    profile: "Profile",
    sessions: "Sessions",
    save: "Save",
    storageUsed: "Storage used",
    uploadedVideos: "Uploaded videos",
    averageLength: "Average length",
    totalRecordingTime: "Total duration",
    approvedVideos: "Approved videos",
    withGps: "With GPS",
    distanceDriven: "Distance",
    inProcessing: "Processing",
    failedRecordings: "Failed",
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
    emptyPlaylist: "This playlist is empty",
    emptyPlaylistHint: "Open a recording in the library and tick this playlist there.",
    noPlaylists: "No playlists yet. Create one to group recordings.",
    noPlaylistsTitle: "No playlists yet",
    noPlaylistsHint: "Create one to group recordings.",
    selectPlaylistTitle: "Choose a playlist",
    selectPlaylist: "Its videos show up here.",
    allPlaylists: "All playlists",
    playlistKind: "Playlist",
    playlistMissingTitle: "Playlist not found",
    playlistMissingHint: "It may have been removed. Choose another one from the list.",
    renamePlaylist: "Rename playlist",
    deletePlaylist: "Delete",
    deletePlaylistTitle: "Delete {name}?",
    deletePlaylistHint: "The videos stay in the library. The share link stops working.",
    totalDuration: "total",
    viewLabel: "View",
    plates: "Plates",
    searchPlates: "Search plates",
    emptyPlatesTitle: "No plates yet",
    emptyPlatesHint: "Recognized plates appear here once you approve their recordings.",
    emptyPlateSearchTitle: "No matching plates",
    emptyPlateSearchHint: "Try a number, a country or a city, or clear the search.",
    allPlates: "All plates",
    plateKind: "Plate",
    plateMissingTitle: "Plate not found",
    plateMissingHint: "It doesn't appear in any approved recording. Choose another one from the list.",
    selectPlateTitle: "Choose a plate",
    selectPlate: "Its videos show up here.",
    unknownCountry: "Unknown country",
    plateUncertain: "This number is not surely readable.",
    editorPlates: "Plates",
    editorPlatesHint: "Choose a time to see that moment in the video.",
    emptyEditorPlates: "No plates stored for this recording.",
    plateNumber: "Number",
    plateCountry: "Country",
    plateCountryHint: "DE",
    plateCity: "City",
    plateConfidence: "Read confidence",
    savePlate: "Save plate",
    addPlate: "Add a plate",
    restorePlate: "Use automatic reading",
    plateCorrected: "Corrected",
    plateNumberRequired: "Enter a plate number.",
    plateOutlines: "Highlight plates",
    editorPlatesLoading: "Loading plates…",
    editorPlatesFailed: "Couldn't load the plates.",
    emptyEditorPlatesHint: "Add one by hand at the moment shown in the video.",
    editPlate: "Edit {name}",
    jumpToPlate: "Show in video at {name}",
    plateOutsideCut: "Outside the cut",
    plateNoTime: "No time",
    plateUncertainShort: "Uncertain",
    cancelPlateEdit: "Cancel",
    addPlateShort: "Add",
    plateSaveFailed: "Couldn't save the plate. Check the entries and try again.",
    plateAddedAt: "Saved at {name} in the video.",
    plateRestored: "Automatic reading restored",
    plateMenu: "Actions for {name}",
    plateMenuEdit: "Edit",
    deletePlateTitle: "Delete plate?",
    deletePlateBody:
        "This plate will be removed from the whole recording and won't be recognized in it again. This can't be undone.",
    plateDeleted: "Plate deleted",
    plateDeleteFailed: "Couldn't delete the plate. Try again.",
    routePlaces: "From the driven route",
    platePlaces: "From recognized plates",
    placeCities: "Cities",
    placeCountries: "Countries",
    emptyRoutePlaces: "No cities or countries from the driven route yet.",
    emptyPlatePlaces: "No cities or countries from recognized plates yet.",
    confirmCancel: "Cancel",
    confirmRemove: "Remove",
    deleteRecordingTitle: "Delete recording?",
    deleteRecordingBody:
        "This recording and every camera view that belongs to it will be deleted for good. This can't be undone.",
    removeFromPlaylistTitle: "Remove from playlist?",
    removeFromPlaylistBody: "The video will be removed from the playlist “{name}”. It stays in your library.",
    clearTrimTitle: "Remove cut?",
    clearTrimBody:
        "The saved cut will be removed. The whole recording will show everywhere again, including on shared links.",
    revokeSessionTitle: "Revoke session?",
    revokeSessionBody: "This device will be signed out. To sign in there again, you need your password or a passkey.",
    analysisDrivableArea: "Drivable area",
    analysisSolidLines: "No overtaking",
    analysisSolidLineWarning: "No overtaking warning",
    analysisTurnSignals: "Turn signals",
    analysisLaneChanges: "Lane change paths",
    analysisSignalLeft: "LEFT",
    analysisSignalRight: "RIGHT",
    analysisSignalHazard: "HAZARD",
    analysisStopLines: "Stop lines",
    analysisYieldLines: "Yield lines",
    analysisYieldLineViolation: "Yield line violation",
    analysisConstructionLines: "Roadworks lines",
    analysisStopLineTag: "STOP",
    analysisYieldLineTag: "YIELD",
    analysisConstructionLineTag: "ROADWORKS",
};

const de: Record<CloudKey, string> = {
    product: "DashBase",
    login: "Anmelden",
    password: "Passwort",
    apiUnreachable: "Der Server ist nicht erreichbar. Versuch es gleich noch einmal.",
    logout: "Abmelden",
    dashboard: "Übersicht",
    library: "Mediathek",
    editor: "Editor",
    trips: "Fahrten",
    shares: "Teilen",
    settings: "Einstellungen",
    videos: "Videos",
    videosOne: "Video",
    storage: "Speicher",
    tripCount: "Fahrten",
    tripCountOne: "Fahrt",
    favorites: "Favoriten",
    emptyLibrary: "Noch keine freigegebenen Aufnahmen.",
    emptyLibraryTitle: "Noch keine freigegebenen Aufnahmen",
    emptyLibraryHint: "Lade Aufnahmen in der Mediathek hoch und schalte sie unter Ausstehend frei.",
    emptySearchTitle: "Keine passenden Aufnahmen",
    emptySearchHint: "Probiere ein anderes Wort oder leere die Suche.",
    emptyMapTitle: "Noch keine Routen",
    emptyMapHint: "Freigegebene Aufnahmen mit GPS-Daten erscheinen hier als Route.",
    drop: "Dateien ablegen oder auswählen",
    pending: "Ausstehend",
    map: "Karte",
    approve: "Freischalten",
    description: "Beschreibung",
    keywords: "Schlagwörter",
    descriptionRequired: "Eine Beschreibung ist nötig.",
    uploadFiles: "Dateien hochladen",
    uploadFolder: "Ordner hochladen",
    uploadTrayProgress: "Upload: {done} von {total} fertig",
    uploadTrayFinished: "Upload fertig",
    uploadTrayFinishedWithErrors: "Upload mit Fehlern fertig",
    uploadTrayQueued: "Wartend",
    uploadTrayLocal: "Lokal",
    uploadTrayLocalHint: "Direkt über dein lokales Netzwerk verbunden",
    uploadTrayCollapse: "Uploads einklappen",
    uploadTrayExpand: "Uploads ausklappen",
    uploadTrayRetry: "Erneut versuchen",
    uploadDuplicate: "Dieses Video ist schon in deiner Mediathek.",
    processingTrayActive: "Aufnahmen in Verarbeitung ({name})",
    processingTrayFinished: "Bereit zur Prüfung",
    processingTrayFinishedWithErrors: "Mit Fehlern fertig",
    processingTrayHint: "Aufnahmen erscheinen unter Ausstehend, sobald alle Schritte fertig sind.",
    processingStepsLabel: "Verarbeitungsschritte für {name}",
    processingStepsToggle: "Schritte",
    processingStepProbe: "Videodaten",
    processingStepPoster: "Vorschaubild",
    processingStepGps: "GPS-Track",
    processingStepPlayback: "Wiedergabekopie",
    processingStepPlates: "Kennzeichen",
    processingStepDistance: "Abstand",
    processingStepAnalysis: "Videoanalyse",
    processingPartTraffic: "Verkehr und Fahrspuren",
    processingStateWaiting: "Wartet",
    processingStateRunning: "Läuft…",
    processingStateRetrying: "Neuer Versuch",
    processingStateDone: "Fertig",
    processingStateDoneIn: "Fertig · {name} ms",
    processingStateSkipped: "Nicht nötig",
    processingStateNoGps: "Keine GPS-Daten",
    processingStateFailed: "Fehlgeschlagen",
    processingStatePartlyFailed: "Teilweise fehlgeschlagen",
    processingWaitingCameras: "Wartet auf die anderen Kameras",
    processingWaitingUpload: "Wartet auf zugehörige Uploads",
    processingStepFailedNote: "Du kannst die Aufnahme trotzdem prüfen.",
    processingFailedSteps: "Fehlgeschlagen: {name}",
    partUploadFailed: "Upload unterbrochen. Erneut versuchen setzt am letzten Teil fort.",
    channelFront: "Vorderansicht",
    channelRear: "Heckansicht",
    channelInterior: "Innenansicht",
    channelSide: "Seitenansicht",
    emptyEditorFailedTitle: "Verarbeitung fehlgeschlagen",
    emptyEditorFailedHint:
        "Links eine fehlgeschlagene Aufnahme wählen und erneut versuchen. Nach einem Ordnerwechsel den Speicherpfad prüfen.",
    retryProcessing: "Erneut versuchen",
    assetNotReady: "Diese Aufnahme ist noch nicht bereit.",
    assetFailed: "Verarbeitung fehlgeschlagen",
    emptyEditorPendingTitle: "Nichts wartet auf Freigabe",
    emptyEditorPendingHint:
        "Fertige Aufnahmen warten hier auf Freigabe. Freigegebene Aufnahmen findest du in der Mediathek — dort kannst du auch weitere hochladen.",
    emptyEditorPickTitle: "Aufnahme wählen",
    emptyEditorPickHint: "Wähle links eine Aufnahme, prüfe sie hier, schneide bei Bedarf und schalte sie frei.",
    editDetails: "Angaben bearbeiten",
    title: "Titel",
    keywordsHint: "Schlagwörter, mit Komma getrennt",
    saving: "Wird gespeichert…",
    saved: "Gespeichert",
    approved: "Freigegeben",
    close: "Schließen",
    openRoute: "Klick auf eine Route öffnet das Video an dieser Stelle",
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
        "Der Ordner muss auf dem DashBase-Rechner schon vorhanden sein. Liegt er auf einem Netzlaufwerk, verbinde es zuerst.",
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
        "DashBase startet mit einem lokalen Ordner (data/dashbase-objects auf dem DashBase-Rechner). Du kannst ihn behalten oder hier einen anderen wählen, zum Beispiel auf einer anderen Festplatte oder einem NAS. Der Pfad kommt nie vom Handy oder Browser.",
    storagePathHelpLocal:
        "Gleicher Rechner wie DashBase: Standard behalten oder anderen Ordner anlegen und den vollständigen Pfad einfügen. Windows-Beispiel: D:\\DashBaseVideos. Linux/macOS-Beispiel: /home/du/dashbase-videos.",
    storagePathHelpNasWindows:
        "Optional, NAS unter Windows: Im Explorer die Freigabe als Netzlaufwerk verbinden (z. B. Z:). Ordner öffnen, Pfad aus der Adressleiste kopieren und hier einfügen — etwa Z:\\Dashcam.",
    storagePathHelpNasLinux:
        "Optional, NAS unter Linux: Freigabe zuerst einhängen (NFS oder SMB), dann den Mount-Pfad einfügen — etwa /mnt/nas/dashbase oder /media/nas/videos.",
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
    publicEmpty: "Noch keine öffentlichen Aufnahmen",
    publicSignIn: "Anmelden",
    publicBack: "Zurück",
    publicOpenPlaylist: "Playlist öffnen",
    publicNotFound: "Diese Aufnahme ist nicht verfügbar.",
    publicPlay: "Abspielen",
    publicPause: "Pause",
    publicFullscreen: "Vollbild",
    publicExitFullscreen: "Vollbild verlassen",
    publicSeek: "Wiedergabeposition",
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
    sharePasswordWrong: "Falsches Passwort. Prüf es und versuch es noch einmal.",
    profile: "Profil",
    sessions: "Sitzungen",
    save: "Speichern",
    storageUsed: "Belegter Speicher",
    uploadedVideos: "Hochgeladene Videos",
    averageLength: "Durchschnittliche Länge",
    totalRecordingTime: "Gesamte Aufnahmezeit",
    approvedVideos: "Freigegebene Videos",
    withGps: "Mit GPS",
    distanceDriven: "Gefahrene Strecke",
    inProcessing: "In Verarbeitung",
    failedRecordings: "Fehlgeschlagen",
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
    emptyPlaylist: "Diese Playlist ist leer",
    emptyPlaylistHint: "Öffne eine Aufnahme in der Mediathek und hake diese Playlist dort an.",
    noPlaylists: "Noch keine Playlists. Lege eine an, um Aufnahmen zu gruppieren.",
    noPlaylistsTitle: "Noch keine Playlists",
    noPlaylistsHint: "Lege eine an, um Aufnahmen zu gruppieren.",
    selectPlaylistTitle: "Wähle eine Playlist",
    selectPlaylist: "Ihre Videos erscheinen dann hier.",
    allPlaylists: "Alle Playlists",
    playlistKind: "Playlist",
    playlistMissingTitle: "Playlist nicht gefunden",
    playlistMissingHint: "Vielleicht wurde sie entfernt. Wähle eine andere aus der Liste.",
    renamePlaylist: "Playlist umbenennen",
    deletePlaylist: "Löschen",
    deletePlaylistTitle: "{name} löschen?",
    deletePlaylistHint: "Die Videos bleiben in der Mediathek. Der Freigabelink funktioniert danach nicht mehr.",
    totalDuration: "gesamt",
    viewLabel: "Ansicht",
    plates: "Kennzeichen",
    searchPlates: "Kennzeichen suchen",
    emptyPlatesTitle: "Noch keine Kennzeichen",
    emptyPlatesHint: "Erkannte Kennzeichen erscheinen hier, sobald du ihre Aufnahmen freigibst.",
    emptyPlateSearchTitle: "Keine passenden Kennzeichen",
    emptyPlateSearchHint: "Probiere eine Nummer, ein Land oder eine Stadt, oder leere die Suche.",
    allPlates: "Alle Kennzeichen",
    plateKind: "Kennzeichen",
    plateMissingTitle: "Kennzeichen nicht gefunden",
    plateMissingHint: "Es kommt in keiner freigegebenen Aufnahme vor. Wähle ein anderes aus der Liste.",
    selectPlateTitle: "Wähle ein Kennzeichen",
    selectPlate: "Seine Videos erscheinen dann hier.",
    unknownCountry: "Unbekanntes Land",
    plateUncertain: "Diese Nummer ist nicht sicher lesbar.",
    editorPlates: "Kennzeichen",
    editorPlatesHint: "Wähle einen Zeitpunkt, um diese Stelle im Video zu sehen.",
    emptyEditorPlates: "Für diese Aufnahme ist noch kein Kennzeichen gespeichert.",
    plateNumber: "Nummer",
    plateCountry: "Land",
    plateCountryHint: "DE",
    plateCity: "Stadt",
    plateConfidence: "Lesesicherheit",
    savePlate: "Kennzeichen speichern",
    addPlate: "Kennzeichen hinzufügen",
    restorePlate: "Automatische Lesung verwenden",
    plateCorrected: "Korrigiert",
    plateNumberRequired: "Trage eine Kennzeichennummer ein.",
    plateOutlines: "Kennzeichen hervorheben",
    editorPlatesLoading: "Kennzeichen werden geladen…",
    editorPlatesFailed: "Die Kennzeichen konnten nicht geladen werden.",
    emptyEditorPlatesHint: "Trage eines von Hand ein, an der Stelle, die das Video gerade zeigt.",
    editPlate: "{name} bearbeiten",
    jumpToPlate: "Im Video bei {name} zeigen",
    plateOutsideCut: "Außerhalb des Schnitts",
    plateNoTime: "Ohne Zeitpunkt",
    plateUncertainShort: "Unsicher",
    cancelPlateEdit: "Abbrechen",
    addPlateShort: "Hinzufügen",
    plateSaveFailed: "Das Kennzeichen konnte nicht gespeichert werden. Prüfe die Eingaben und versuch es noch einmal.",
    plateAddedAt: "Wird bei {name} im Video gespeichert.",
    plateRestored: "Automatische Lesung wiederhergestellt",
    plateMenu: "Aktionen für {name}",
    plateMenuEdit: "Bearbeiten",
    deletePlateTitle: "Kennzeichen löschen?",
    deletePlateBody:
        "Dieses Kennzeichen wird aus der ganzen Aufnahme entfernt und darin nicht wieder erkannt. Das lässt sich nicht rückgängig machen.",
    plateDeleted: "Kennzeichen gelöscht",
    plateDeleteFailed: "Das Kennzeichen ließ sich nicht löschen. Versuch es noch einmal.",
    routePlaces: "Aus der gefahrenen Route",
    platePlaces: "Aus erkannten Kennzeichen",
    placeCities: "Städte",
    placeCountries: "Länder",
    emptyRoutePlaces: "Noch keine Städte oder Länder aus der gefahrenen Route.",
    emptyPlatePlaces: "Noch keine Städte oder Länder aus erkannten Kennzeichen.",
    confirmCancel: "Abbrechen",
    confirmRemove: "Entfernen",
    deleteRecordingTitle: "Aufnahme löschen?",
    deleteRecordingBody:
        "Diese Aufnahme wird mit allen zugehörigen Kameraansichten endgültig gelöscht. Das lässt sich nicht rückgängig machen.",
    removeFromPlaylistTitle: "Aus Playlist entfernen?",
    removeFromPlaylistBody:
        "Das Video wird aus der Playlist „{name}“ entfernt. In deiner Mediathek bleibt es erhalten.",
    clearTrimTitle: "Schnitt entfernen?",
    clearTrimBody:
        "Der gespeicherte Schnitt wird entfernt. Überall ist dann wieder die ganze Aufnahme zu sehen, auch über geteilte Links.",
    revokeSessionTitle: "Sitzung widerrufen?",
    revokeSessionBody:
        "Dieses Gerät wird abgemeldet. Um dich dort wieder anzumelden, brauchst du dein Passwort oder einen Passkey.",
    analysisDrivableArea: "Fahrbahnfläche",
    analysisSolidLines: "Überholverbot",
    analysisSolidLineWarning: "Warnung am Überholverbot",
    analysisTurnSignals: "Blinker",
    analysisLaneChanges: "Spurwechselpfade",
    analysisSignalLeft: "LINKS",
    analysisSignalRight: "RECHTS",
    analysisSignalHazard: "WARN",
    analysisStopLines: "Haltelinien",
    analysisYieldLines: "Wartelinien",
    analysisYieldLineViolation: "Verstoß an der Wartelinie",
    analysisConstructionLines: "Baustellenlinien",
    analysisStopLineTag: "HALT",
    analysisYieldLineTag: "WARTELINIE",
    analysisConstructionLineTag: "BAUSTELLE",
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

/** Fills `{name}` in a cloud string, such as a playlist confirmation. */
export function ctName(key: CloudKey, name: string): string {
    return ct(key).replaceAll("{name}", () => name);
}

/** A count with its noun, such as "1 Video" or "3 Videos". */
export function countLabel(count: number, noun: "videos" | "tripCount"): string {
    return `${count} ${ct(count === 1 ? `${noun}One` : noun)}`;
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

const GIBIBYTE = 1024 ** 3;
const MISSING_METRIC = "–";

function cloudNumberLocale(): string {
    return cloudLang() === "de" ? "de-DE" : "en-GB";
}

function formatCloudNumber(value: number, maximumFractionDigits: number, minimumFractionDigits = 0): string {
    return new Intl.NumberFormat(cloudNumberLocale(), {
        minimumFractionDigits,
        maximumFractionDigits,
    }).format(value);
}

/** Keep small libraries readable in gigabytes instead of rounding them to zero. */
function gigabyteFractionDigits(gb: number): number {
    if (!(gb > 0) || gb >= 1) return gb >= 1 ? 1 : 0;
    let digits = 3;
    while (digits < 12 && Number(gb.toFixed(digits)) === 0) digits += 1;
    return digits;
}

/** Dashboard storage: always gigabytes with 1024³, localized, without a quota. */
export function formatGigabytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return MISSING_METRIC;
    const gb = bytes / GIBIBYTE;
    return `${formatCloudNumber(gb, gigabyteFractionDigits(gb))} GB`;
}

/** Dashboard duration through the cloud clock formatter; missing length shows a dash. */
export function formatDashboardDuration(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return MISSING_METRIC;
    return formatDuration(seconds);
}

/** Dashboard distance in kilometres with one decimal; missing GPS distance shows a dash. */
export function formatDistanceKm(meters: number | null | undefined): string {
    if (meters == null || !Number.isFinite(meters) || meters < 0) return MISSING_METRIC;
    return `${formatCloudNumber(meters / 1000, 1, 1)} km`;
}

/** Whole percent in the cloud locale, such as "91%" or "91 %". */
export function formatPercent(ratio: number): string {
    if (!Number.isFinite(ratio)) return MISSING_METRIC;
    return new Intl.NumberFormat(cloudNumberLocale(), { style: "percent", maximumFractionDigits: 0 }).format(ratio);
}
