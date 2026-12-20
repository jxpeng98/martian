import {describe, expect, it, vi} from 'vitest';
import {
  appendBlocksDeep,
  markdownToBlocksWithSync,
  diffBlocks,
  type BlockChildrenAppendClient,
  type AppendedBlockMapping,
  type BlockBaseline,
} from '../src/index.js';

const uuid = 'aaaabbbb-cccc-dddd-eeee-ffff11112222';
const compact = uuid.replace(/-/g, '').toUpperCase();
const parse = (s: string) =>
  markdownToBlocksWithSync(s, {sync: {extendedSyntax: true}});
const pair = parse('First\n\nLast').blocks;
function mapping(path: number[], id: string): AppendedBlockMapping {
  return {path, block: {object: 'block', id}};
}
function remote(...batches: string[][]) {
  const append = vi.fn<
    BlockChildrenAppendClient['blocks']['children']['append']
  >(async () => {
    const ids = batches.shift();
    if (!ids) throw new Error('unexpected append');
    return {
      object: 'list',
      type: 'block',
      block: {},
      has_more: false,
      next_cursor: null,
      results: ids.map(id => ({object: 'block' as const, id})),
    };
  });
  return {client: {blocks: {children: {append}}}, append};
}
describe('block mapping integrity', () => {
  it.each([
    [mapping([0], uuid), mapping([1], compact)],
    [mapping([0], 'page')],
    [mapping([1], 'second')],
    [mapping([0], ' ')],
    [mapping([0], 'anchor')],
  ])(
    'rejects invalid checkpoints before the first request (%j)',
    async (...resumeMappings) => {
      const {client, append} = remote();
      await expect(
        appendBlocksDeep(client, 'page', pair, {
          resumeMappings,
          after: 'anchor',
        }),
      ).rejects.toThrow(/duplicate|prefix/);
      expect(append).not.toHaveBeenCalled();
    },
  );
  it.each([
    [uuid, compact],
    ['anchor', 'other'],
    ['page', 'other'],
    [' ', 'other'],
  ])(
    'rejects malformed IDs without confirming any of the batch (%s)',
    async (...ids) => {
      const {client} = remote(ids);
      const onAppend = vi.fn();
      await expect(
        appendBlocksDeep(client, 'page', pair, {onAppend, after: 'anchor'}),
      ).rejects.toMatchObject({
        partial: {blockMappings: [], appendedBlocks: []},
        failedPath: [0],
      });
      expect(onAppend).not.toHaveBeenCalled();
    },
  );
  it('keeps only the confirmed prefix when a later batch reuses an ID', async () => {
    const {client} = remote([uuid], [compact]);
    const onAppend = vi.fn();
    await expect(
      appendBlocksDeep(client, 'page', pair, {batchSize: 1, onAppend}),
    ).rejects.toMatchObject({
      partial: {blockMappings: [mapping([0], uuid)]},
      failedPath: [1],
    });
    expect(onAppend).toHaveBeenCalledTimes(1);
  });
  it('prevents a child from reusing its confirmed parent ID', async () => {
    const {client} = remote([compact]);
    const {blocks} = parse('> [!note] Parent\n> Body');
    await expect(
      appendBlocksDeep(client, 'page', blocks, {
        resumeMappings: [mapping([0], uuid)],
      }),
    ).rejects.toMatchObject({
      partial: {blockMappings: [mapping([0], uuid)]},
      failedPath: [0, 0],
    });
  });
  it('resumes ID-only mappings after a table header created inline', async () => {
    const {client, append} = remote(['last']);
    const {blocks} = parse('|Name|\n|---|\n|First|\n|Second|');
    const result = await appendBlocksDeep(client, 'page', blocks, {
      resumeMappings: [mapping([0, 1], 'row'), mapping([0], 'table')],
    });
    expect(append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        block_id: 'table',
        position: {type: 'after_block', after_block: {id: 'row'}},
      }),
    );
    expect(result.blockMappings.map(m => m.path)).toEqual([
      [0],
      [0, 1],
      [0, 2],
    ]);
  });
  it.each([
    'uuid alias',
    'repeated key',
    'cycle',
    'dangling child',
    'missing ID',
    'wrong key',
  ])('rejects a corrupt baseline including deleted descendants (%s)', fault => {
    const {sync, blocks} = parse('Retain');
    const key = sync.root[0].syncKey;
    const entry = {
      syncKey: key,
      blockId: uuid,
      blockType: 'paragraph',
      nodeType: 'paragraph' as const,
      childKeys: [],
      contentHash: sync.root[0].contentHash,
    };
    const before: BlockBaseline = {
      rootKeys: [key, 'deleted'],
      nodes: {
        [key]: entry,
        deleted: {
          ...entry,
          syncKey: 'deleted',
          blockId: 'parent',
          childKeys: ['leaf'],
        },
        leaf: {...entry, syncKey: 'leaf', blockId: 'child'},
      },
    };
    const leaf = before.nodes.leaf;
    if (fault === 'uuid alias') leaf.blockId = compact;
    if (fault === 'repeated key') before.rootKeys.push(key);
    if (fault === 'cycle') leaf.childKeys = ['deleted'];
    if (fault === 'dangling child') leaf.childKeys = ['missing'];
    if (fault === 'missing ID') leaf.blockId = '';
    if (fault === 'wrong key') leaf.syncKey = 'other';
    expect(
      diffBlocks(before, {
        sync,
        blocksByKey: {[key]: blocks[0]},
        incrementalSafe: true,
      }),
    ).toMatchObject({
      operations: [],
      requiresFullReplace: true,
      reason: expect.stringMatching(/mapping/),
    });
  });
});
