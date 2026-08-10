import i18n from "./index.js";

/**
 * Number/date formatting (raz.25, DESIGN §7): Intl with the locale from
 * i18next, so a language switch re-formats every surface without extra
 * state. Units themselves render via the units table's display_name, never
 * through translation files — these helpers cover counts/dates only.
 */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(i18n.language, options).format(value);
}

export function formatDateTime(
  value: string | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(i18n.language, options).format(
    new Date(value),
  );
}
