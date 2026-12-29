import { describe, expect, it } from 'vitest';
import {
  createImageAttachmentManifestArtifact,
  createSavedItemsJsonArtifact,
  createSavedItemsMarkdownArtifact,
} from '../core/export/secondary-artifacts';
import type { SavedItem } from '../core/saved-items';

describe('Phase 5 product surface helpers', () => {
  it('creates optional saved-item and image export artifacts', () => {
    const savedItems: SavedItem[] = [
      {
        id: 'saved-1',
        syncId: 'sync-1',
        kind: 'snippet',
        title: 'Prompt',
        content: 'Summarize this.',
        tags: ['prompt'],
        createdAt: 1,
        updatedAt: 2,
      },
    ];

    expect(createSavedItemsMarkdownArtifact(savedItems).content).toContain('Summarize this.');
    expect(JSON.parse(createSavedItemsJsonArtifact(savedItems).content).items[0].id).toBe(
      'saved-1',
    );
    expect(
      createImageAttachmentManifestArtifact([
        {
          id: 'image-1',
          fileName: 'chart.png',
          mimeType: 'image/png',
          sizeBytes: 128,
          status: 'metadata_available',
          sourceMessageIds: ['message-1'],
        },
      ]).content,
    ).toContain('chart.png');
  });
});
