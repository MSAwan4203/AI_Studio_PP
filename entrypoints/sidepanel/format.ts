import type { SupportedLocale } from '../../core/i18n';

export const COMPACT_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

export interface FormatTimeOptions {
  emptyText?: string;
  dateTimeFormat?: Intl.DateTimeFormatOptions | null;
}

export function formatTime(
  value: number | null | undefined,
  locale?: SupportedLocale,
  options: FormatTimeOptions = {},
): string {
  const { emptyText = '', dateTimeFormat = COMPACT_TIME_FORMAT_OPTIONS } = options;
  if (!value) return emptyText;
  return dateTimeFormat
    ? new Date(value).toLocaleString(locale, dateTimeFormat)
    : new Date(value).toLocaleString(locale);
}
