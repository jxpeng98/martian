import * as notion from '../src/notion';
import {appendBlocksDeep, AppendBlocksDeepError} from '../src/notion/upload';
import type {
  AppendBlockChildrenParameters,
  AppendBlockChildrenResponse,
} from '@notionhq/client/build/src/api-endpoints';
import {describe, expect, it, vi} from 'vitest';

describe('appendBlocksDeep', () => {
  it.each([
    {type: 'start'},
    {type: 'after_block', after_block: {id: 'anchor'}},
  ] as const)(
    'maps only new blocks when a $type append includes existing siblings',
    async position => {
      const calls: any[] = [];
      const events: any[] = [];
      const client = {
        blocks: {
          children: {
            append: async (args: any) => {
              calls.push(args);
              const created = args.children.map((block: any) => ({
                ...block,
                id: `created-${calls.length}`,
              }));
              return {
                results: args.position
                  ? [...created, {id: 'existing', type: 'paragraph'}]
                  : created,
                has_more: !!args.position,
                next_cursor: args.position ? 'existing-tail' : null,
              } as AppendBlockChildrenResponse;
            },
          },
        },
      };
      const result = await appendBlocksDeep(
        client,
        'page',
        [
          notion.bulletedListItem(
            [notion.richText('new parent')],
            [notion.bulletedListItem([notion.richText('new leaf')])],
          ),
          notion.bulletedListItem([notion.richText('next new sibling')]),
        ],
        {
          position,
          batchSize: 1,
          onAppend: event => {
            events.push(event);
          },
        },
      );
      expect(
        result.blockMappings.map(item => [item.path, item.block.id]),
      ).toEqual([
        [[0], 'created-1'],
        [[0, 0], 'created-2'],
        [[1], 'created-3'],
      ]);
      expect(result.topLevelBlocks.map(block => block.id)).toEqual([
        'created-1',
        'created-3',
      ]);
      expect(calls[1].block_id).toBe('created-1');
      expect(calls[1].position).toBeUndefined();
      expect(calls[2].position).toEqual({
        type: 'after_block',
        after_block: {id: 'created-1'},
      });
      expect(events.map(event => event.result.results.length)).toEqual([
        1, 1, 1,
      ]);
      expect(
        events.every(
          event => !event.result.has_more && event.result.next_cursor === null,
        ),
      ).toBe(true);
    },
  );

  it.each([
    [[{id: 'only-one', type: 'paragraph'}], 'expected 2 blocks, received 1'],
    [
      [
        {id: 'first', type: 'paragraph'},
        {type: 'paragraph'},
        {id: 'old', type: 'paragraph'},
      ],
      'missing id',
    ],
    [
      [
        {id: 'first', type: 'paragraph'},
        {id: 'second', type: 'heading_1'},
        {id: 'old', type: 'paragraph'},
      ],
      'unexpected block type',
    ],
  ])(
    'rejects an invalid new prefix before reporting progress (%s)',
    async (results, message) => {
      let events = 0;
      const client = {
        blocks: {
          children: {
            append: async () => ({results}) as AppendBlockChildrenResponse,
          },
        },
      };
      await expect(
        appendBlocksDeep(
          client,
          'page',
          [notion.paragraph([]), notion.paragraph([])],
          {
            position: {type: 'start'},
            onAppend: () => {
              events++;
            },
          },
        ),
      ).rejects.toThrow(message as string);
      expect(events).toBe(0);
    },
  );

  it('does not accept extra results for an end append', async () => {
    const client = {
      blocks: {
        children: {
          append: async () =>
            ({
              results: [
                {id: 'new', type: 'paragraph'},
                {id: 'extra', type: 'paragraph'},
              ],
            }) as AppendBlockChildrenResponse,
        },
      },
    };
    await expect(
      appendBlocksDeep(client, 'page', [notion.paragraph([])], {
        position: {type: 'end'},
      }),
    ).rejects.toThrow('expected 1 blocks, received 2');
  });

  it('validates resume paths and reuses confirmed parents without appending them twice', async () => {
    const calls: any[] = [];
    const client = {
      blocks: {
        children: {
          append: async (args: any) => {
            calls.push(args);
            return {
              results: args.children.map((block: any) => ({
                ...block,
                id: 'child',
              })),
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };
    const blocks = [
      notion.bulletedListItem(
        [notion.richText('root')],
        [notion.bulletedListItem([notion.richText('leaf')])],
      ),
    ];
    const mapping = {
      path: [0],
      block: {id: 'confirmed', type: 'bulleted_list_item'} as any,
    };
    const result = await appendBlocksDeep(client, 'page', blocks, {
      resumeMappings: [mapping],
    });
    expect(calls.map(call => call.block_id)).toEqual(['confirmed']);
    expect(result.blockMappings.map(item => item.block.id)).toEqual([
      'confirmed',
      'child',
    ]);
    await expect(
      appendBlocksDeep(client, 'page', blocks, {
        resumeMappings: [{...mapping, path: [0, 0]}],
      }),
    ).rejects.toThrow('parent');
    await expect(
      appendBlocksDeep(client, 'page', blocks, {
        resumeMappings: [{...mapping, path: [4]}],
      }),
    ).rejects.toThrow('outside');
    expect(calls).toHaveLength(1);
  });
  it('creates a large table with its first row and appends the remaining rows in batches', async () => {
    const calls: any[] = [];
    let counter = 0;
    const client = {
      blocks: {
        children: {
          append: async (args: any) => {
            calls.push(args);
            return {
              results: args.children.map((block: any) => ({
                ...block,
                id: `id-${++counter}`,
              })),
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };
    const rows = Array.from({length: 202}, (_, i) =>
      notion.tableRow([[notion.richText(`row ${i}`)]]),
    );
    const result = await appendBlocksDeep(client, 'page', [
      notion.table(rows, 1),
    ]);
    expect(calls.map(call => call.children.length)).toEqual([1, 100, 100, 1]);
    expect(calls[0].children[0].table.children).toHaveLength(1);
    expect(result.blockMappings[1].path).toEqual([0, 1]);
    expect(result.topLevelBlocks).toHaveLength(1);
  });

  it('checks descendants before writing and retains confirmed batches on failure', async () => {
    const calls: any[] = [];
    const client = {
      blocks: {
        children: {
          append: async (args: any) => {
            calls.push(args);
            if (calls.length === 2) throw new Error('second batch failed');
            return {
              results: args.children.map((block: any, i: number) => ({
                ...block,
                id: `id-${i}`,
              })),
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };
    await expect(
      appendBlocksDeep(client, 'page', [
        notion.bulletedListItem(
          [],
          [notion.paragraph([notion.richText('x'.repeat(2001))])],
        ),
      ]),
    ).rejects.toThrow('2000');
    expect(calls).toHaveLength(0);
    try {
      await appendBlocksDeep(
        client,
        'page',
        Array.from({length: 101}, () =>
          notion.paragraph([notion.richText('ok')]),
        ),
      );
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(AppendBlocksDeepError);
      expect(
        (error as AppendBlocksDeepError).partial.blockMappings,
      ).toHaveLength(100);
      expect((error as AppendBlocksDeepError).failedPath).toEqual([100]);
    }
  });

  it('splits batches by UTF-8 bytes and rejects invalid batch sizes', async () => {
    const sizes: number[] = [];
    const client = {
      blocks: {
        children: {
          append: async (args: any) => {
            sizes.push(
              new TextEncoder().encode(
                JSON.stringify({
                  children: args.children,
                  position: args.position,
                }),
              ).length,
            );
            return {
              results: args.children.map((block: any, i: number) => ({
                ...block,
                id: `id-${sizes.length}-${i}`,
              })),
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };
    const big = notion.paragraph(
      Array.from({length: 70}, () => notion.richText('汉'.repeat(2000))),
    );
    await appendBlocksDeep(client, 'page', [big, big]);
    expect(sizes).toHaveLength(2);
    expect(sizes.every(size => size <= 500_000)).toBe(true);
    await expect(
      appendBlocksDeep(client, 'page', [], {batchSize: 0}),
    ).rejects.toThrow('positive integer');
  });
  it('should append deeply nested list items across multiple requests', async () => {
    const appended: Array<{
      block_id: string;
      children: notion.Block[];
      position?: AppendBlockChildrenParameters['position'];
    }> = [];
    let counter = 0;

    const client = {
      blocks: {
        children: {
          append: async ({
            block_id,
            children,
            position,
          }: {
            block_id: string;
            children: notion.Block[];
            position?: AppendBlockChildrenParameters['position'];
          }): Promise<AppendBlockChildrenResponse> => {
            appended.push({block_id, children, position});

            return {
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: children.map(child => ({
                object: 'block',
                id: `block-${++counter}`,
                type: child.type ?? 'paragraph',
                has_children: false,
              })),
              block: {},
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };

    const blocks = [
      notion.bulletedListItem(
        [notion.richText('Level 1')],
        [
          notion.bulletedListItem(
            [notion.richText('Level 2')],
            [
              notion.bulletedListItem(
                [notion.richText('Level 3')],
                [notion.bulletedListItem([notion.richText('Level 4')])],
              ),
            ],
          ),
        ],
      ),
    ];

    const result = await appendBlocksDeep(client, 'parent-page', blocks);

    expect(result.requestCount).toBe(4);
    expect(result.topLevelBlocks.map(block => block.id)).toStrictEqual([
      'block-1',
    ]);
    expect(result.blockMappings.map(mapping => mapping.path)).toStrictEqual([
      [0],
      [0, 0],
      [0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(appended.map(call => call.block_id)).toStrictEqual([
      'parent-page',
      'block-1',
      'block-2',
      'block-3',
    ]);

    appended.forEach(call => {
      call.children.forEach(child => {
        const data =
          child.type && typeof child.type === 'string'
            ? (child as Record<string, unknown>)[child.type]
            : undefined;
        if (data && typeof data === 'object' && 'children' in data) {
          expect(data.children).toBeUndefined();
        }
      });
    });
  });

  it('should chunk sibling appends to Notion maximum batch size', async () => {
    const appended: Array<{
      block_id: string;
      children: notion.Block[];
      position?: AppendBlockChildrenParameters['position'];
    }> = [];
    let counter = 0;

    const client = {
      blocks: {
        children: {
          append: async ({
            block_id,
            children,
            position,
          }: {
            block_id: string;
            children: notion.Block[];
            position?: AppendBlockChildrenParameters['position'];
          }): Promise<AppendBlockChildrenResponse> => {
            appended.push({block_id, children, position});

            return {
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: children.map(child => ({
                object: 'block',
                id: `block-${++counter}`,
                type: child.type ?? 'paragraph',
                has_children: false,
              })),
              block: {},
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };

    const blocks = Array.from({length: 101}, (_, index) =>
      notion.bulletedListItem([notion.richText(`Item ${index + 1}`)]),
    );

    await appendBlocksDeep(client, 'parent-page', blocks);

    expect(appended).toHaveLength(2);
    expect(appended[0]?.children).toHaveLength(100);
    expect(appended[1]?.children).toHaveLength(1);
    expect(appended[1]?.position).toStrictEqual({
      type: 'after_block',
      after_block: {id: 'block-100'},
    });
  });

  it('should preserve an explicit starting position and expose response paths', async () => {
    const positions: Array<AppendBlockChildrenParameters['position']> = [];
    const beforeAppend = vi.fn();
    const client = {
      blocks: {
        children: {
          append: async ({
            children,
            position,
          }: {
            children: notion.Block[];
            position?: AppendBlockChildrenParameters['position'];
          }): Promise<AppendBlockChildrenResponse> => {
            positions.push(position);
            return {
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: children.map((child, index) => ({
                object: 'block',
                id: `created-${index}`,
                type: child.type ?? 'paragraph',
                has_children: false,
              })),
              block: {},
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };

    const result = await appendBlocksDeep(
      client,
      'parent-page',
      [notion.paragraph([notion.richText('First')])],
      {position: {type: 'start'}, beforeAppend},
    );

    expect(positions).toStrictEqual([{type: 'start'}]);
    expect(beforeAppend).toHaveBeenCalledExactlyOnceWith({
      parentId: 'parent-page',
      position: {type: 'start'},
      children: [notion.paragraph([notion.richText('First')])],
      paths: [[0]],
    });
    expect(result.blockMappings).toHaveLength(1);
    expect(result.blockMappings[0]?.path).toStrictEqual([0]);
  });

  it('should keep the legacy after option compatible with position', async () => {
    let receivedPosition: AppendBlockChildrenParameters['position'];
    const client = {
      blocks: {
        children: {
          append: async ({children, position}: any) => {
            receivedPosition = position;
            return {
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: children.map((child: notion.Block) => ({
                object: 'block',
                id: 'created-1',
                type: child.type ?? 'paragraph',
                has_children: false,
              })),
              block: {},
            } as AppendBlockChildrenResponse;
          },
        },
      },
    };

    await appendBlocksDeep(
      client,
      'parent-page',
      [notion.paragraph([notion.richText('First')])],
      {after: 'existing-block'},
    );

    expect(receivedPosition).toStrictEqual({
      type: 'after_block',
      after_block: {id: 'existing-block'},
    });
  });

  it('should fail when a created parent id is missing for deferred children', async () => {
    const client = {
      blocks: {
        children: {
          append: async (): Promise<AppendBlockChildrenResponse> =>
            ({
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: [
                {
                  object: 'block',
                  type: 'bulleted_list_item',
                  has_children: false,
                },
              ],
              block: {},
            }) as AppendBlockChildrenResponse,
        },
      },
    };

    const blocks = [
      notion.bulletedListItem(
        [notion.richText('Parent')],
        [notion.bulletedListItem([notion.richText('Child')])],
      ),
    ];

    await expect(
      appendBlocksDeep(client, 'parent-page', blocks),
    ).rejects.toThrow('missing id');
  });

  it('should fail before reporting an append when response indexes do not match the input batch', async () => {
    let appendEventCount = 0;
    const client = {
      blocks: {
        children: {
          append: async (): Promise<AppendBlockChildrenResponse> =>
            ({
              object: 'list',
              type: 'block',
              next_cursor: null,
              has_more: false,
              results: [
                {
                  object: 'block',
                  id: 'block-1',
                  type: 'bulleted_list_item',
                  has_children: false,
                },
              ],
              block: {},
            }) as AppendBlockChildrenResponse,
        },
      },
    };

    const blocks = [
      notion.bulletedListItem([notion.richText('First')]),
      notion.bulletedListItem([notion.richText('Second')]),
    ];

    await expect(
      appendBlocksDeep(client, 'parent-page', blocks, {
        onAppend: () => {
          appendEventCount += 1;
        },
      }),
    ).rejects.toThrow('expected 2 blocks, received 1');
    expect(appendEventCount).toBe(0);
  });
});
