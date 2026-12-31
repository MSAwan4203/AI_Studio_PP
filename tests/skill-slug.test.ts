import { describe, expect, it } from 'vitest';
import { createSkillDraft } from '../core/skill/creator-tool';
import { createUniqueSkillName, normalizeSkillSlug, sanitizeSkillSlug } from '../core/skill/slug';

describe('core/skill/slug', () => {
  describe('sanitizeSkillSlug', () => {
    it('trims, lowercases, replaces invalid characters, collapses hyphens, and strips edge hyphens', () => {
      expect(sanitizeSkillSlug('  My Cool_Skill!! v2  ')).toBe('my-cool-skill-v2');
      expect(sanitizeSkillSlug('---Hello---World---')).toBe('hello-world');
      expect(sanitizeSkillSlug('alpha/beta:gamma')).toBe('alpha-beta-gamma');
    });

    it('returns an empty string for blank or non-ASCII-only input', () => {
      expect(sanitizeSkillSlug('')).toBe('');
      expect(sanitizeSkillSlug('   ')).toBe('');
      expect(sanitizeSkillSlug('!!!___---')).toBe('');
      expect(sanitizeSkillSlug('参考材料写作')).toBe('');
    });
  });

  describe('normalizeSkillSlug', () => {
    it('returns a deterministic skill-<shortHash> fallback when input normalizes to empty', () => {
      const fromEmpty = normalizeSkillSlug('');
      const fromChinese = normalizeSkillSlug('参考材料写作');
      expect(fromEmpty).toMatch(/^skill-[0-9a-z]{2,8}$/);
      expect(fromChinese).toMatch(/^skill-[0-9a-z]{2,8}$/);
      expect(normalizeSkillSlug('参考材料写作')).toBe(fromChinese);
      expect(fromChinese).not.toBe(fromEmpty);
    });

    it('supports custom onEmpty fallback values and throwing mode', () => {
      expect(normalizeSkillSlug('!!!', { onEmpty: () => 'skill' })).toBe('skill');
      expect(normalizeSkillSlug('   ', { onEmpty: () => '' })).toBe('');
      expect(() =>
        normalizeSkillSlug('###', {
          onEmpty: () => {
            throw new Error('Skill name cannot be empty');
          },
        }),
      ).toThrow('Skill name cannot be empty');
    });

    it('supports optional maxLength truncation after normalization', () => {
      const longName = `  ${'A'.repeat(80)}  `;
      const truncated = normalizeSkillSlug(longName, { maxLength: 64 });
      expect(truncated).toBe('a'.repeat(64));
      expect(truncated.length).toBe(64);
    });

    it('preserves creator-tool 64-character truncation and empty-name error contract', () => {
      const validInstructions = 'Follow these detailed step-by-step instructions carefully.';
      const draft = createSkillDraft({
        name: 'A'.repeat(80),
        description: 'Long name skill',
        instructions: validInstructions,
      });
      expect(draft.draft.name).toBe('a'.repeat(64));

      expect(() =>
        createSkillDraft({
          name: '!!!',
          description: 'Invalid name skill',
          instructions: validInstructions,
        }),
      ).toThrow('Skill name cannot be empty');
    });
  });

  describe('createUniqueSkillName', () => {
    it('returns the normalized name when unoccupied', () => {
      const occupied = new Set<string>(['other-skill']);
      expect(createUniqueSkillName('My Skill', occupied)).toBe('my-skill');
    });

    it('resolves collisions by appending suffixes 2..999', () => {
      const occupied = new Set<string>(['demo', 'demo-2', 'demo-3']);
      expect(createUniqueSkillName('Demo', occupied)).toBe('demo-4');
    });

    it('throws when suffixes 2..999 are exhausted and supports custom onExhausted', () => {
      const occupied = new Set<string>(['demo']);
      for (let suffix = 2; suffix < 1000; suffix += 1) {
        occupied.add(`demo-${suffix}`);
      }

      expect(() => createUniqueSkillName('Demo', occupied)).toThrow(
        'Unable to generate a unique name for Skill: Demo',
      );
      expect(() =>
        createUniqueSkillName('Demo', occupied, {
          onExhausted: (preferred) => {
            throw new Error(`Unable to generate a unique name for remote Skill: ${preferred}`);
          },
        }),
      ).toThrow('Unable to generate a unique name for remote Skill: Demo');
    });

    it('supports custom normalizeName hooks', () => {
      const occupied = new Set<string>(['custom-slug']);
      expect(
        createUniqueSkillName('ignored', occupied, {
          normalizeName: () => 'custom-slug',
        }),
      ).toBe('custom-slug-2');
    });
  });
});
