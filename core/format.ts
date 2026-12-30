export interface FormatBytesOptions {
  byteUnit?: string;
  kbDecimals?: number;
  mbDecimals?: number;
  space?: boolean;
}

export function formatBytes(bytes: number, options: FormatBytesOptions = {}): string {
  const { byteUnit = 'B', kbDecimals = 1, mbDecimals = 1, space = true } = options;
  const sep = space ? ' ' : '';
  if (bytes < 1024) return `${bytes}${sep}${byteUnit}`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kbDecimals === 0 ? Math.round(kb) : kb.toFixed(kbDecimals)}${sep}KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mbDecimals === 0 ? Math.round(mb) : mb.toFixed(mbDecimals)}${sep}MB`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
