import {it, expect, describe} from 'vitest';
import type {AppendBlockChildrenResponse} from '@notionhq/client';
import {
  analyzeMarkdown,
  toNotionEnhancedMarkdown,
  planMarkdownEdit,
  segmentMarkdown,
  equivalentMarkdown,
  diffBlocks,
  markdownToBlocksWithSync,
  appendBlocksDeep,
  type Block,
  type SyncOptions,
  type SyncNode,
  type SyncBlockRecord,
} from '../src/index.js';

const syntax = {extendedSyntax: true};
const source = [
  'Introduction',
  '> [!note] Parent ^note\n> First line\n>\n> > [!tip]- **Nested** ^inner\n> > Body ^body\n>\n> Last line',
  '![Caption](https://example.org/img.png)',
  'End',
].join('\n\n');

function mapped(note: string, options: SyncOptions = syntax) {
  const {sync, blocks} = markdownToBlocksWithSync(note, {sync: options});
  const blocksByKey: Record<string, Block> = {};
  const nodes: Record<string, SyncBlockRecord> = {};
  function index(children: SyncNode[], rendered: Block[]) {
    expect(children).toHaveLength(rendered.length);
    children.forEach((child, i) => {
      const block = rendered[i];
      const type = block.type!;
      blocksByKey[child.syncKey] = block;
      nodes[child.syncKey] = {
        syncKey: child.syncKey,
        blockId: 'id-' + child.path.join('.'),
        nodeType: child.nodeType,
        blockType: type,
        contentHash: child.contentHash,
        childKeys: child.children.map(c => c.syncKey),
        explicitKey: child.identity.explicitKey,
        matchText: child.identity.plainText,
      };
      const data = (block as unknown as Record<string, {children?: Block[]}>)[
        type
      ];
      index(child.children, data.children ?? []);
    });
  }
  index(sync.root, blocks);
  return {
    rootKeys: sync.root.map(n => n.syncKey),
    nodes,
    sync,
    blocks,
    blocksByKey,
    incrementalSafe: true,
  };
}

describe('extended block identities', () => {
  it.each(['note', 'warning-', 'toggle'])(
    'isolates repeated images in nested %s containers',
    kind => {
      const marker = kind === 'warning-' ? '[!warning]-' : '[!' + kind + ']';
      const picture = (caption: string) =>
        '![' + caption + '](https://example.org/plot.png)';
      const container = (title: string, captions: string[]) =>
        [
          '> ' + marker + ' ' + title + ' ^' + title,
          '> > [!hint] Details',
          ...captions.map(caption => '> > ' + picture(caption)),
        ].join('\n');
      const first = container('one', ['A', 'B']);
      const second = container('two', ['A', 'B']);
      const doc = mapped(first + '\n\n' + second);
      const next = mapped(container('one', ['B', 'A']) + '\n\n' + second);
      const diff = diffBlocks(doc, next);
      expect(diff.requiresFullReplace).toBe(false);
      expect(
        diff.operations.map(op => (op.type === 'append' ? null : op.blockId)),
      ).toEqual([
        'id-0',
        'id-0.0',
        'id-0.0.0',
        'id-0.0.1',
        'id-1',
        'id-1.0',
        'id-1.0.0',
        'id-1.0.1',
      ]);
      expect(diff.operations.filter(op => op.type !== 'keep')).toMatchObject([
        {type: 'patch', blockId: 'id-0.0.0'},
        {type: 'patch', blockId: 'id-0.0.1'},
      ]);
      const ambiguous = mapped(
        first + '\n\n' + container('two', ['Added', 'Changed', 'B']),
      );
      expect(diffBlocks(doc, ambiguous)).toMatchObject({
        operations: [],
        requiresFullReplace: true,
        reasonCode: 'ambiguous-images',
      });
    },
  );
  it('keeps repeated image slots when captions swap or a new copy is inserted', () => {
    const image = (caption: string) =>
      '![' + caption + '](https://example.org/a.png)';
    const doc = (...names: string[]) => mapped(names.map(image).join('\n\n'));
    const before = doc('A', 'B', 'C');
    expect(diffBlocks(before, doc('C', 'B', 'A')).operations).toMatchObject([
      {type: 'patch', blockId: 'id-0'},
      {type: 'keep', blockId: 'id-1'},
      {type: 'patch', blockId: 'id-2'},
    ]);
    expect(
      diffBlocks(before, doc('A', 'New', 'B', 'C')).operations,
    ).toMatchObject([
      {type: 'keep', blockId: 'id-0'},
      {type: 'append'},
      {type: 'keep', blockId: 'id-1'},
      {type: 'keep', blockId: 'id-2'},
    ]);
    expect(
      diffBlocks(doc('Same', 'Same', 'Same'), doc('Same', '', 'Same'))
        .operations,
    ).toMatchObject([
      {type: 'keep', blockId: 'id-0'},
      {type: 'patch', blockId: 'id-1'},
      {type: 'keep', blockId: 'id-2'},
    ]);
  });
  it.each([
    ['Body', '<u>Body</u>', '1.1.0'],
    ['Body', 'new text', '1.1.0'],
    ['Nested', 'Updated', '1.1'],
    ['Caption', 'New caption', '2'],
    ['Caption', '', '2'],
    ['Introduction', '<span color="red">Introduction</span>', '0'],
  ])('patches only %s changed to %s', (from, to, id) => {
    const before = mapped(source);
    const after = mapped(source.replace(from, to));
    const result = diffBlocks(before, after);
    expect(result.requiresFullReplace).toBe(false);
    expect(result.operations).toHaveLength(before.sync.flat.length);
    expect(result.operations.filter(op => op.type !== 'keep')).toMatchObject([
      {type: 'patch', blockId: 'id-' + id},
    ]);
    if (to === '')
      expect(after.blocks[2]).toMatchObject({image: {caption: []}});
  });
  it('retains every mapped ID on repeat sync and appends a new child independently', () => {
    const doc = mapped(source);
    expect(
      diffBlocks(doc, mapped(source)).operations.every(
        op => op.type === 'keep',
      ),
    ).toBe(true);
    const more = mapped(
      source.replace('> > Body ^body', '> > Body ^body\n> >\n> > New'),
    );
    expect(
      diffBlocks(doc, more).operations.filter(op => op.type !== 'keep'),
    ).toMatchObject([{type: 'append', parentKey: 'root/explicit/inner'}]);
  });
  it('preserves nested IDs when changing a toggle heading label', () => {
    const note =
      '<details>\n<summary>## Test ^title</summary>\n\nBody ^body\n</details>';
    const before = mapped(note);
    const result = diffBlocks(before, mapped(note.replace('Test', 'Changed')));
    expect(result.operations).toMatchObject([
      {type: 'patch', blockId: 'id-0'},
      {type: 'keep', blockId: 'id-0.0'},
    ]);
  });
  it('rejects duplicate IDs spanning a toggle and a normal block', () => {
    const doc = mapped(source + '\n\nDuplicate ^inner');
    expect(diffBlocks(undefined, doc)).toMatchObject({
      requiresFullReplace: true,
      operations: [],
    });
  });
  it('defers nested contents and maps the complete hierarchy on upload', async () => {
    const {blocks, sync} = mapped(source);
    const parents: string[] = [];
    let count = 0;
    const result = await appendBlocksDeep(
      {
        blocks: {
          children: {
            append: async ({block_id, children}) => {
              expect(JSON.stringify(children)).not.toContain('"children"');
              parents.push(block_id);
              return {
                results: children.map(child => ({
                  id: 'b' + ++count,
                  type: child.type,
                })),
              } as AppendBlockChildrenResponse;
            },
          },
        },
      },
      'page',
      blocks,
    );
    expect(parents).toEqual(['page', 'b2', 'b6']);
    expect(result.blockMappings.map(m => m.path.join('.')).sort()).toEqual(
      sync.flat.map(n => n.path.join('.')).sort(),
    );
  });
});

describe('Markdown v2 boundaries', () => {
  it('treats the nested toggle and its surrounding callout as a unit', () => {
    const md = toNotionEnhancedMarkdown(source, syntax);
    const group = md.slice(
      md.indexOf('<callout'),
      md.indexOf('</callout>') + 10,
    );
    expect(planMarkdownEdit(md, md.replace('Last line', 'Tail'))).toMatchObject(
      {
        type: 'update_content',
        update_content: {
          content_updates: [
            {old_str: group, new_str: group.replace('Last line', 'Tail')},
          ],
        },
      },
    );
    const bytes = Buffer.byteLength(JSON.stringify(group));
    expect(segmentMarkdown(md, bytes)).toEqual([
      'Introduction',
      group,
      md.slice(md.indexOf('![')),
    ]);
    expect(segmentMarkdown(md, bytes - 1)).toBeUndefined();
    expect(planMarkdownEdit(md, md)).toBeUndefined();
    expect(
      equivalentMarkdown(
        md,
        md.replace('yellow_bg', 'red_bg').replace('green_bg', 'red_bg'),
      ),
    ).toBe(false);
    expect(equivalentMarkdown(md, md.replace('Caption', 'Other'))).toBe(false);
    expect(equivalentMarkdown(md, md.replace('Body', '<u>Body</u>'))).toBe(
      false,
    );
  });
  it('ignores literal closing tags and never splits on inner blank lines', () => {
    const inner =
      '<toggle>\nTitle\n\n```md\n</toggle>\n\ncode\n```\n\nTail\n</toggle>';
    const all = 'Start\n\n' + inner + '\n\nEnd';
    expect(
      segmentMarkdown(all, Buffer.byteLength(JSON.stringify(inner))),
    ).toEqual(['Start', inner, 'End']);
    expect(planMarkdownEdit(all, all.replace('Tail', 'Last'))).toMatchObject({
      update_content: {content_updates: [{old_str: inner}]},
    });
    expect(
      segmentMarkdown(all.slice(0, all.lastIndexOf('</toggle>'))),
    ).toBeUndefined();
  });
});

it('keeps legacy and migration rendering independent of extended options', () => {
  const old = {identityVersion: 2, preserveLegacyRendering: true} as const;
  expect(markdownToBlocksWithSync(source, {sync: {...old, ...syntax}})).toEqual(
    markdownToBlocksWithSync(source, {sync: old}),
  );
  expect(() =>
    markdownToBlocksWithSync(source, {sync: {identityVersion: 1, ...syntax}}),
  ).toThrow('identityVersion');
  expect(analyzeMarkdown(source).requiresBlocks).toBe(true);
  expect(analyzeMarkdown(source, syntax)).toEqual({
    requiresBlocks: false,
    needsIdentityCheck: true,
  });
});
