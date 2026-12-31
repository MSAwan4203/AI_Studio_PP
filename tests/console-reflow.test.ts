import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('packages/local-backend/src/preview-server.ts', 'utf8');

describe('local console narrow-width reflow', () => {
  it('constrains the mobile app grid with minmax(0, 1fr)', () => {
    // The mobile @media (max-width: 980px) override must use minmax(0, 1fr)
    // so the sidebar column can shrink instead of forcing document overflow.
    expect(css).toContain('grid-template-columns: minmax(0, 1fr);');
  });

  it('allows the sidebar to shrink below its content size', () => {
    // min-width: 0 on .sidebar is what lets grid-template-columns: minmax(0, 1fr)
    // actually take effect; without it the sidebar's min-content size expands
    // every console view beyond the viewport at 320px.
    expect(css).toContain('min-width: 0;');
  });

  it('wraps console navigation buttons instead of scrolling horizontally', () => {
    // The mobile nav must use flex-wrap so all six navigation buttons stay
    // visible within the viewport instead of overflowing to the right. Other
    // intentional overflow-x: auto rules (tables, code blocks) are unrelated.
    expect(css).toContain('.nav { flex-direction: row; flex-wrap: wrap; }');
    expect(css).not.toContain('.nav { flex-direction: row; overflow-x: auto; }');
  });
});
