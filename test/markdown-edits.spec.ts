import {it, expect, describe} from 'vitest';
import {
  analyzeMarkdown,
  planMarkdownEdit,
  toNotionEnhancedMarkdown,
} from '../src/markdown-api.js';
import {MarkdownReader} from '../src/core.js';
import {
  markdownToSyncDocument,
  markdownToBlocksWithSync,
  diffBlocks,
} from '../src/blocks.js';

describe('Markdown v2', () => {
  it('reuses unchanged source ranges without leaking a rewritten AST or stale offsets', () => {
    const reader = new MarkdownReader();
    const source = 'a `literal`';
    const ranges = reader.literalRanges(source);
    expect(reader.literalRanges(source)).toBe(ranges);
    expect(reader.literalRanges('new ' + source)).toEqual([[6, 15]]);
    const doc = markdownToSyncDocument('updated', {identityVersion: 2}, reader);
    expect(doc.root[0].identity.plainText).toBe('updated');
    reader.literalRanges('<div>example</div>');
    markdownToSyncDocument('<div>example</div>', {identityVersion: 2}, reader);
    expect(reader.takeRoot('<div>example</div>').children?.[0].type).toBe(
      'html',
    );
  });
  it('selects the engine after the host resolves attachments and links', () => {
    expect(
      analyzeMarkdown('# Heading\n\n[link](https://example.org)')
        .requiresBlocks,
    ).toBe(false);
    expect(analyzeMarkdown('id ^first').needsIdentityCheck).toBe(true);
    for (const source of [
      '> [!info]- Note',
      '[[missing]]',
      '<div>hi</div>',
      '[ref]: https://example.org',
      'a ![x](url) b',
    ]) {
      expect(analyzeMarkdown(source).requiresBlocks).toBe(true);
    }
    expect(toNotionEnhancedMarkdown('%%secret%%\n==yellow== ^id')).toBe(
      '\n<span color="yellow_bg">yellow</span>',
    );
  });
  it('plans one compact update and one suffix-only append', () => {
    const source = 'A'.repeat(15000) + '\n\n旧段落\n\nLast';
    expect(planMarkdownEdit(source, source)).toBeUndefined();
    expect(
      planMarkdownEdit(source, source.replace('旧段落', '新段落')),
    ).toEqual({
      type: 'update_content',
      update_content: {
        content_updates: [{old_str: '旧段落', new_str: '新段落'}],
      },
    });
    expect(planMarkdownEdit(source, source + '\n\n追加')).toEqual({
      type: 'insert_content',
      insert_content: {position: {type: 'end'}, content: '追加'},
    });
  });
  it('round-trips inserts, deletions, repeats, inline symbols and blank lines', () => {
    const samples = [
      '',
      ' ',
      'X',
      'A\n\nA',
      'A\n\nA\n\nB',
      'B\n\nA',
      'A\n\n',
      'A\n\n\n\nB',
      '😄\n\n$&',
      'B\n\nA\n\nB',
      'aa\n\na\n\naaa',
    ];
    for (const a of samples)
      for (const b of samples) {
        const op = planMarkdownEdit(a, b);
        if (!op) expect(a).toBe(b);
        else if (op.type === 'insert_content') {
          const {content, position} = op.insert_content;
          if (position.type === 'before_content') {
            expect(
              a.replace(
                position.anchor,
                () => content + '\n\n' + position.anchor,
              ),
            ).toBe(b);
          } else {
            expect((position.type === 'end' ? a + '\n\n' : '') + content).toBe(
              b,
            );
          }
        } else {
          const [{old_str, new_str}] = op.update_content.content_updates;
          expect(old_str).not.toBe('');
          expect(a.indexOf(old_str)).toBe(a.lastIndexOf(old_str));
          expect(a.replace(old_str, () => new_str)).toBe(b);
        }
      }
  });
});

it('plans mapped updates independently of a host or API client', () => {
  const {blocks, sync} = markdownToBlocksWithSync('New ^id\n\nExtra', {
    sync: {identityVersion: 2},
  });
  const blocksByKey = Object.fromEntries(
    sync.root.map((node, i) => [node.syncKey, blocks[i]]),
  );
  const diff = diffBlocks(
    {
      rootKeys: ['old'],
      nodes: {
        old: {
          syncKey: 'old',
          explicitKey: 'id',
          blockId: 'kept',
          nodeType: 'paragraph',
          blockType: 'paragraph',
          contentHash: 'before',
          childKeys: [],
        },
      },
    },
    {sync, blocksByKey, incrementalSafe: true},
  );
  expect(diff.operations).toMatchObject([
    {type: 'patch', blockId: 'kept'},
    {type: 'append'},
  ]);
});
