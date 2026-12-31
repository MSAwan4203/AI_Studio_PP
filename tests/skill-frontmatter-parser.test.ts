import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSkillDoc, parseSkillFrontmatter, readString } from '../core/skill/skill-doc-parser';

describe('parseSkillFrontmatter', () => {
  it('returns null when no frontmatter fence exists', () => {
    expect(parseSkillFrontmatter('# Title\n\nBody paragraph.')).toBeNull();
    expect(parseSkillFrontmatter('\uFEFF# Title\n\nBody paragraph.')).toBeNull();
  });

  it('strips UTF-8 BOM and parses CRLF frontmatter with quoted and folded scalars', () => {
    const raw = [
      '\uFEFF---',
      "name: 'demo-skill'",
      'description: >-',
      '  First line of folded',
      '  description text.',
      'version: "1.2.3"',
      '---',
      '',
      '# Demo Skill',
      '',
      'Body content.',
    ].join('\r\n');

    const parsed = parseSkillFrontmatter(raw);
    expect(parsed).not.toBeNull();
    expect(readString(parsed?.meta, 'name')).toBe('demo-skill');
    expect(readString(parsed?.meta, 'description')).toBe('First line of folded description text.');
    expect(readString(parsed?.meta, 'version')).toBe('1.2.3');
    expect(parsed?.body).toBe('# Demo Skill\r\n\r\nBody content.');
  });

  it('falls back to "skill" in parseSkillDoc when name normalizes to empty', () => {
    const parsed = parseSkillDoc(
      ['---', 'name: "!!!"', 'description: Fallback test', '---', '', 'Body'].join('\n'),
      'SKILL.md',
    );
    expect(parsed.name).toBe('skill');
    expect(parsed.description).toBe('Fallback test');
  });
});

describe('bundled skill strict frontmatter contracts', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('../core/skill/bundled-assets');
  });

  it('officecli-library parses BOM, CRLF, single quotes, and >- folded descriptions', async () => {
    const rawSkill = [
      '\uFEFF---',
      "name: 'officecli-docx'",
      'description: >-',
      '  Create and edit Word',
      '  documents safely.',
      '---',
      '',
      '# OfficeCLI DOCX',
      '',
      'Doc body.',
    ].join('\r\n');

    vi.doMock('../core/skill/bundled-assets', () => ({
      bundledSkillAssets: {
        read: vi.fn(async () => rawSkill),
        list: vi.fn(async () => []),
      },
    }));

    const { loadThirdPartyOfficeCliSkills } = await import('../core/skill/officecli-library');
    const [skill] = await loadThirdPartyOfficeCliSkills(['officecli-docx']);
    expect(skill.name).toBe('officecli-docx');
    expect(skill.description).toBe('Create and edit Word documents safely.');
    expect(skill.instructions).toContain('# OfficeCLI DOCX');
  });

  it('officecli-library throws strict errors when frontmatter or required fields are missing', async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('# H1 Title\n\nFirst paragraph without frontmatter.')
      .mockResolvedValueOnce('---\nname: officecli-docx\n---\n\nBody without description.');

    vi.doMock('../core/skill/bundled-assets', () => ({
      bundledSkillAssets: {
        read,
        list: vi.fn(async () => []),
      },
    }));

    const { loadThirdPartyOfficeCliSkills } = await import('../core/skill/officecli-library');
    await expect(loadThirdPartyOfficeCliSkills(['officecli-docx'])).rejects.toThrow(
      'OfficeCLI skill is missing frontmatter.',
    );
    await expect(loadThirdPartyOfficeCliSkills(['officecli-docx'])).rejects.toThrow(
      'OfficeCLI skill frontmatter must include name and description.',
    );
  });

  it('spec-driven-develop-library parses BOM, CRLF, single quotes, and >- folded descriptions', async () => {
    const rawSkill = [
      '\uFEFF---',
      "name: 'deep-discuss'",
      'description: >-',
      '  Structured multi-angle',
      '  discussion workflow.',
      "version: '2.1.0'",
      '---',
      '',
      '# Deep Discuss',
      '',
      'Workflow body.',
    ].join('\r\n');

    vi.doMock('../core/skill/bundled-assets', () => ({
      bundledSkillAssets: {
        read: vi.fn(async () => rawSkill),
        list: vi.fn(async () => []),
      },
    }));

    const { loadThirdPartySpecDrivenDevelopSkills } = await import(
      '../core/skill/spec-driven-develop-library'
    );
    const [skill] = await loadThirdPartySpecDrivenDevelopSkills(['deep-discuss']);
    expect(skill.name).toBe('deep-discuss');
    expect(skill.description).toBe('Structured multi-angle discussion workflow.');
    expect(skill.metadata?.version).toBe('2.1.0');
  });

  it('spec-driven-develop-library throws strict errors when frontmatter or required fields are missing', async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('# H1 Title\n\nFirst paragraph without frontmatter.')
      .mockResolvedValueOnce('---\ndescription: Missing name\n---\n\nBody.');

    vi.doMock('../core/skill/bundled-assets', () => ({
      bundledSkillAssets: {
        read,
        list: vi.fn(async () => []),
      },
    }));

    const { loadThirdPartySpecDrivenDevelopSkills } = await import(
      '../core/skill/spec-driven-develop-library'
    );
    await expect(loadThirdPartySpecDrivenDevelopSkills(['deep-discuss'])).rejects.toThrow(
      'Spec-Driven Develop skill is missing frontmatter.',
    );
    await expect(loadThirdPartySpecDrivenDevelopSkills(['deep-discuss'])).rejects.toThrow(
      'Spec-Driven Develop skill frontmatter must include name and description.',
    );
  });
});
