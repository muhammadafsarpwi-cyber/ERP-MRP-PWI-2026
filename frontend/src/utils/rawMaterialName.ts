/**
 * Whole-word checks for "raw material" in department, warehouse and item
 * names/codes.
 *
 * Plain substring checks misfire on real names: "Wire D-raw-ing" contains
 * "raw", and "Fo-rm-ing" / "Perfo-rm-ance" contain "rm". These match only a
 * standalone word, e.g. "Raw Material Store", "RM Store", "RM-002-SPI".
 */
const RAW_WORD = /\braw\b/i;
const RM_WORD = /\brm\b/i;

/** "raw" as a whole word ("Raw Material", "Raw Store"); never "Wire Drawing". */
export const hasRawWord = (name?: string | null): boolean => RAW_WORD.test(name || '');

/** "raw" or "rm" as a whole word ("Raw Material (RM)", "RM Store", "RM-001-CCD"). */
export const isRawMaterialName = (name?: string | null): boolean =>
  RAW_WORD.test(name || '') || RM_WORD.test(name || '');
