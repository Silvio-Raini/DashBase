/**
 * False while another DashBase surface covers the loaded editor. Global editor
 * shortcuts and file drops stay off then, so they cannot act on a hidden player.
 */
export function isEditorSurfaceActive(): boolean {
    return __PORTABLE__ || document.body.classList.contains("dashbase-editor");
}
