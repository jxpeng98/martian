import {describe, expect, it} from 'vitest';
import {markdownToBlocksWithSync, markdownToSyncDocument} from '../src/index';

const parse = (body: string) =>
  markdownToBlocksWithSync(body, {sync: {identityVersion: 2}});

describe('sync identity and rendering v2', () => {
  it('keeps Chinese sibling keys when inserting a new item', () => {
    const before = parse('- 苹果\n- 香蕉').sync.flat;
    const after = parse('- 西瓜\n- 苹果\n- 香蕉').sync.flat;
    expect(before.map(node => node.syncKey)).toEqual(
      after.slice(1).map(node => node.syncKey),
    );
    expect(before[0].syncKey).toContain('苹果');
  });

  it('uses explicit IDs independently of body and heading scope', () => {
    const before = parse('# Old\n\nBefore ^stable-id');
    const after = parse('# New\n\nAfter ^stable-id');
    expect(before.sync.flat[1].syncKey).toBe(after.sync.flat[1].syncKey);
    expect(after.sync.flat[1].identity.explicitKey).toBe('stable-id');
    expect(JSON.stringify(after.blocks)).not.toContain('^stable-id');
  });

  it('diagnoses duplicate IDs across different parents and repeated text', () => {
    const duplicate = parse('- One\n  - Child ^same\n- Two\n  - Other ^same');
    expect(duplicate.sync.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'duplicate-explicit-anchor',
        level: 'error',
      }),
    );
    expect(new Set(duplicate.sync.flat.map(node => node.syncKey)).size).toBe(4);
    expect(parse('- Same\n- Same').sync.diagnostics).toContainEqual(
      expect.objectContaining({code: 'ambiguous-node-identity'}),
    );
  });

  it('preserves inline images, trailing text, hard breaks and nested lists in order', () => {
    const result = parse(
      '- before  \n  line ![x](https://example.com/x.png) after\n  - child',
    );
    const root = result.blocks[0] as any;
    expect(
      root.bulleted_list_item.rich_text
        .map((item: any) => item.text.content)
        .join(''),
    ).toBe('before\nline ');
    expect(
      root.bulleted_list_item.children.map((block: any) => block.type),
    ).toEqual(['image', 'paragraph', 'bulleted_list_item']);
    expect(result.sync.flat.map(node => node.path)).toEqual([
      [0],
      [0, 0],
      [0, 1],
      [0, 2],
    ]);
  });

  it('preserves long documents and renders heading 4', () => {
    expect(
      parse(Array.from({length: 1001}, (_, i) => `text ${i}`).join('\n\n'))
        .blocks,
    ).toHaveLength(1001);
    expect(parse('#### Fourth').blocks[0].type).toBe('heading_4');
  });

  it('chunks long inline code without breaking Unicode surrogate pairs', () => {
    const text = 'a'.repeat(1999) + '😀' + 'b'.repeat(2000);
    const block = parse('`' + text + '`').blocks[0] as any;
    const chunks = block.paragraph.rich_text;
    expect(chunks.map((item: any) => item.text.content).join('')).toBe(text);
    expect(
      chunks.every(
        (item: any) =>
          item.text.content.length <= 2000 &&
          item.annotations.code &&
          !/[\uD800-\uDBFF]$/.test(item.text.content),
      ),
    ).toBe(true);
  });

  it('keeps an image-bearing list ID on the list parent, not its trailing paragraph', () => {
    const result = parse(
      '- before ![x](https://example.com/x.png) after ^stable',
    );
    expect(result.sync.root[0].identity.explicitKey).toBe('stable');
    expect(
      result.sync.root[0].children.every(node => !node.identity.explicitKey),
    ).toBe(true);
    expect(JSON.stringify(result.blocks)).not.toContain('^stable');
    expect(result.sync.diagnostics).toEqual([]);
    expect(
      parse('before ![x](https://example.com/x.png) after ^stable').sync
        .diagnostics,
    ).toContainEqual(
      expect.objectContaining({
        code: 'segmented-paragraph-anchor',
        level: 'error',
      }),
    );
  });

  it('keeps legacy keys, hashes and rendering by default', () => {
    const body = '- Before ^stable-id\n- 香蕉\n\n#### Fourth';
    const implicit = markdownToBlocksWithSync(body);
    const explicit = markdownToBlocksWithSync(body, {
      sync: {identityVersion: 1},
    });
    expect(implicit).toEqual(explicit);
    expect(implicit.sync.root[0].syncKey).toBe(
      'root/list-item/before-stable-id/explicit/stable-id',
    );
    expect(implicit.blocks[2].type).toBe('heading_3');
    expect(
      markdownToSyncDocument('```\n^literal\n```', {identityVersion: 2}).root[0]
        .identity.explicitKey,
    ).toBeUndefined();
  });
});
