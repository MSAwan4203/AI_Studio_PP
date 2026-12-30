import { describe, expect, it } from 'vitest';
import { escapeHtml, formatBytes } from '../core/format';
import { COMPACT_TIME_FORMAT_OPTIONS, formatTime } from '../entrypoints/sidepanel/format';

describe('core/format', () => {
  describe('formatBytes', () => {
    it('formats B, 1-decimal KB, and 1-decimal MB by default', () => {
      expect(formatBytes(0)).toBe('0 B');
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(1023)).toBe('1023 B');
      expect(formatBytes(1024)).toBe('1.0 KB');
      expect(formatBytes(2048)).toBe('2.0 KB');
      expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB');
    });

    it('supports native transport bytes unit and 0-decimal KB formatting', () => {
      const nativeOptions = { byteUnit: 'bytes', kbDecimals: 0 };
      expect(formatBytes(512, nativeOptions)).toBe('512 bytes');
      expect(formatBytes(2048, nativeOptions)).toBe('2 KB');
      expect(formatBytes(1536, nativeOptions)).toBe('2 KB');
      expect(formatBytes(1024 * 1024 * 1.5, nativeOptions)).toBe('1.5 MB');
    });

    it('supports compact no-space rounded formatting', () => {
      const compactOptions = { kbDecimals: 0, mbDecimals: 0, space: false };
      expect(formatBytes(512, compactOptions)).toBe('512B');
      expect(formatBytes(2048, compactOptions)).toBe('2KB');
      expect(formatBytes(10 * 1024 * 1024, compactOptions)).toBe('10MB');
    });
  });

  describe('escapeHtml', () => {
    it('escapes &, <, >, ", and single quotes', () => {
      expect(escapeHtml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &#39;');
      expect(escapeHtml(`<div data-x="a'b">&</div>`)).toBe(
        '&lt;div data-x=&quot;a&#39;b&quot;&gt;&amp;&lt;/div&gt;',
      );
      expect(escapeHtml('plain text 123')).toBe('plain text 123');
      expect(escapeHtml('')).toBe('');
    });
  });
});

describe('entrypoints/sidepanel/format', () => {
  describe('formatTime', () => {
    const sampleTimestamp = Date.UTC(2026, 2, 15, 9, 45, 30);

    it('formats timestamps with compact 2-digit date fields by default', () => {
      expect(formatTime(sampleTimestamp, 'en')).toBe(
        new Date(sampleTimestamp).toLocaleString('en', COMPACT_TIME_FORMAT_OPTIONS),
      );
      expect(formatTime(sampleTimestamp, 'zh-CN')).toBe(
        new Date(sampleTimestamp).toLocaleString('zh-CN', COMPACT_TIME_FORMAT_OPTIONS),
      );
    });

    it('supports default locale formatting when dateTimeFormat is null', () => {
      expect(formatTime(sampleTimestamp, 'en', { emptyText: '-', dateTimeFormat: null })).toBe(
        new Date(sampleTimestamp).toLocaleString('en'),
      );
      expect(formatTime(sampleTimestamp, undefined, { emptyText: '-', dateTimeFormat: null })).toBe(
        new Date(sampleTimestamp).toLocaleString(undefined),
      );
    });

    it('returns emptyText for null, undefined, and 0 timestamps', () => {
      expect(formatTime(null, 'en')).toBe('');
      expect(formatTime(undefined, 'en')).toBe('');
      expect(formatTime(0, 'en')).toBe('');
      expect(formatTime(null, 'en', { emptyText: '-' })).toBe('-');
      expect(formatTime(undefined, 'en', { emptyText: 'Never synced' })).toBe('Never synced');
      expect(formatTime(0, 'zh-CN', { emptyText: '-' })).toBe('-');
    });
  });
});
