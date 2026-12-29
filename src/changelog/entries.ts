// User-facing changelog: the single source of truth for the in-app "What's
// new" modal, the generated CHANGELOG.md and the GitHub release notes
// (scripts/generate-changelog-md.mjs / generate-release-notes.mjs). Entries
// are coarse outcome statements a driver cares about - never commit-level
// detail; wording follows .claude/rules/voice.md. Maintained by the changelog
// skill (.claude/skills/changelog/SKILL.md), newest first.
//
// Texts live here as data, NOT as I18nKey entries: the dictionary is baked
// into every prerendered page's i18n island, so routing the ever-growing
// changelog history through it would bloat every page. This module is loaded
// lazily by the modal; the entry bundle only carries latest.ts for the badge.
// No runtime imports - scripts import this file under Node type stripping.

import type { Lang } from "../i18n/index.js";

/** What kind of change an entry announces; drives the icon in the modal and
 *  the group label in the generated markdown. */
export type ChangelogCategory = "support" | "feature" | "improvement" | "fix";

export interface ChangelogEntry {
    /** "<yyyy-mm-dd>.<n>" - see src/changelog/id.ts for the contract. */
    id: string;
    category: ChangelogCategory;
    /** One coarse sentence per locale. English is the source of truth for
     *  meaning (voice.md); the markdown generators emit the English text. */
    text: Record<Lang, string>;
}

export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
    {
        id: "2026-12-29.6",
        category: "fix",
        text: {
            en: "Opening a ready recording no longer waits for other uploads.",
            ru: "Готовая запись открывается, не дожидаясь остальных загрузок.",
            de: "Eine fertige Aufnahme öffnet sich, ohne auf andere Uploads zu warten.",
            es: "Abrir una grabación lista ya no espera a las demás subidas.",
            fr: "L’ouverture d’un enregistrement prêt n’attend plus les autres envois.",
            pl: "Otwarcie gotowego nagrania nie czeka już na pozostałe przesyłania.",
            pt: "Abrir uma gravação pronta não espera mais os outros envios.",
            zh: "打开已就绪的录像时，不再等待其他上传完成。",
            ja: "準備のできた録画を開くとき、ほかのアップロードの完了を待たなくなりました。",
            ko: "준비된 영상을 열 때 다른 업로드가 끝날 때까지 기다리지 않아요.",
        },
    },
    {
        id: "2026-12-29.5",
        category: "fix",
        text: {
            en: "Copy link appears only for public or link-only videos.",
            ru: "«Копировать ссылку» есть только у публичного видео и видео по ссылке.",
            de: "Link kopieren erscheint nur bei öffentlichen Videos und Videos nur per Link.",
            es: "Copiar enlace solo aparece en vídeos públicos o accesibles por enlace.",
            fr: "Copier le lien n’apparaît que pour une vidéo publique ou accessible par lien.",
            pl: "Kopiuj link pojawia się tylko przy filmie publicznym lub dostępnym przez link.",
            pt: "Copiar link aparece apenas em vídeos públicos ou acessíveis por link.",
            zh: "仅当视频为公开或仅限链接访问时，才显示复制链接。",
            ja: "リンクのコピーは、公開またはリンク限定の動画にだけ表示されます。",
            ko: "링크 복사는 공개이거나 링크로만 열린 영상에만 표시돼요.",
        },
    },
    {
        id: "2026-12-29.4",
        category: "fix",
        text: {
            en: "An approved clip opens Re-cut instead of Download.",
            ru: "Одобренный клип открывает «Обрезать снова», а не скачивание.",
            de: "Ein freigeschalteter Clip öffnet Neu schneiden statt Download.",
            es: "Un clip aprobado abre Volver a recortar en lugar de Descargar.",
            fr: "Un extrait approuvé ouvre Recouper au lieu de Télécharger.",
            pl: "Zatwierdzony fragment otwiera Przytnij ponownie zamiast Pobierz.",
            pt: "Um clipe aprovado abre Recortar de novo em vez de Baixar.",
            zh: "已批准的片段打开的是重新剪辑，而不是下载。",
            ja: "承認済みクリップはダウンロードではなく切り直すを開きます。",
            ko: "승인된 클립은 다운로드 대신 다시 자르기를 열어요.",
        },
    },
    {
        id: "2026-12-29.3",
        category: "fix",
        text: {
            en: "Library playback stays inside the saved trim.",
            ru: "В библиотеке воспроизводится только сохранённая обрезка.",
            de: "Die Mediathek spielt nur den gespeicherten Schnitt.",
            es: "En la biblioteca solo se reproduce el recorte guardado.",
            fr: "Dans la bibliothèque, la lecture reste dans le découpage enregistré.",
            pl: "W bibliotece odtwarzany jest tylko zapisany fragment.",
            pt: "Na biblioteca, a reprodução fica só no corte salvo.",
            zh: "资料库播放只覆盖已保存的剪辑范围。",
            ja: "ライブラリでは保存した切り出し範囲だけが再生されます。",
            ko: "라이브러리에서는 저장한 자르기 구간만 재생돼요.",
        },
    },
    {
        id: "2026-12-29.2",
        category: "fix",
        text: {
            en: "Pending lists a clip only after processing finishes.",
            ru: "В списке ожидания клип появляется только после обработки.",
            de: "Unter Ausstehend erscheint ein Clip erst nach der Verarbeitung.",
            es: "Pendiente muestra un clip solo cuando termina el procesamiento.",
            fr: "En attente n’affiche un extrait qu’après la fin du traitement.",
            pl: "Oczekujące pokazuje fragment dopiero po zakończeniu przetwarzania.",
            pt: "Pendente lista um clipe só depois que o processamento termina.",
            zh: "待处理列表仅在处理完成后显示片段。",
            ja: "処理が終わったクリップだけが保留に表示されます。",
            ko: "처리가 끝난 클립만 대기 목록에 표시돼요.",
        },
    },
    {
        id: "2026-12-29.1",
        category: "feature",
        text: {
            en: "Added playlist deletion after confirmation.",
            ru: "Добавлено удаление плейлиста после подтверждения.",
            de: "Playlist nach Bestätigung löschen hinzugefügt.",
            es: "Añadida la eliminación de una lista de reproducción tras confirmar.",
            fr: "Ajout de la suppression d’une playlist après confirmation.",
            pl: "Dodano usuwanie playlisty po potwierdzeniu.",
            pt: "Adicionada a exclusão de playlist após confirmação.",
            zh: "确认后可以删除播放列表。",
            ja: "確認のあとプレイリストを削除できるようになりました。",
            ko: "확인 후 재생목록을 삭제할 수 있어요.",
        },
    },
];
