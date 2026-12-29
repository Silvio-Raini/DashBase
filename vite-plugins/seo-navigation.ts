import type { Lang } from "../src/i18n/index.js";

const LANGUAGE_LABELS: Record<Lang, string> = {
    en: "Languages",
    ru: "Языки",
    de: "Sprachen",
    es: "Idiomas",
    fr: "Langues",
    ja: "言語",
    ko: "언어",
    pl: "Języki",
    pt: "Idiomas",
    zh: "语言",
};

export function getLanguageNavigationLabel(lang: Lang): string {
    return LANGUAGE_LABELS[lang];
}
