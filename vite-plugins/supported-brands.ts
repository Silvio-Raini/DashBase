// Public inventory of supported dashcam brands. It answers "is my dashcam
// supported?", which the parser registry cannot: several brands share one
// parser, and one brand can need several parsers. Real-recording evidence is in
// docs/gps-format-coverage.md; a name here is not a promise for every model.
//
// Used by the WebApplication structured data (seo-prerender.ts).
export const SUPPORTED_BRANDS: readonly string[] = [
    "70mai",
    "Viofo",
    "BlackVue",
    "GoPro",
    "Garmin",
    "Vantrue",
    "Thinkware",
    "Nextbase",
    "REDTIGER",
    "NAVITEL",
    "Mio MiVue",
    "Navman MiVue",
    "FITCAMX",
    "Avylet",
    "iZEEKER",
    "COMTEC",
    "Compartir",
    "Vueroid",
    "Botslab",
    "Neoline",
    "Juscar",
    "Escort",
    "CARCAM",
    "Beferich",
    "DATAKAM",
    "2E Drive",
    "ASPIRING",
    "Sony",
    "JOOYFACT",
    "HP",
    "SilverStone F1",
    "Roadgid",
    "iBOX",
    "DDPAI",
    "Blackview",
    "INNOVV",
    "XEGA",
    "Rexing",
    "comma.ai",
    "E-ACE",
    "Fujida",
    "GKU",
    "Transcend",
    "Mikavi",
    "WonVon",
    "Type S",
];

/** All brand names, for the structured data's feature list. */
export function getAllBrandsCommaSeparated(): string {
    return SUPPORTED_BRANDS.join(", ");
}
