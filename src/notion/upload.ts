import type {
  AppendBlockChildrenParameters,
  AppendBlockChildrenResponse,
} from '@notionhq/client/build/src/api-endpoints.js';
import type {Block} from './blocks.js';
import {blockIdKey} from './block-id.js';

type AppendFn = (
  args: AppendBlockChildrenParameters,
) => Promise<AppendBlockChildrenResponse>;

export interface BlockChildrenAppendClient {
  blocks: {
    children: {
      append: AppendFn;
    };
  };
}

export interface AppendBlocksDeepOptions {
  position?: AppendBlockChildrenParameters['position'];
  /** @deprecated Use `position: {type: 'after_block', ...}`. */
  after?: string;
  batchSize?: number;
  /** Confirmed path mappings from an interrupted append; caller verifies remote state. */
  resumeMappings?: AppendedBlockMapping[];
  beforeAppend?: (request: {
    parentId: string;
    position?: AppendBlockChildrenParameters['position'];
    children: Block[];
    paths: number[][];
  }) => void | Promise<void>;
  onAppend?: (event: {
    parentId: string;
    depth: number;
    inputCount: number;
    paths: number[][];
    result: AppendBlockChildrenResponse;
  }) => void | Promise<void>;
}

export interface AppendedBlockMapping {
  path: number[];
  block: AppendBlockChildrenResponse['results'][number];
}

export interface AppendBlocksDeepResult {
  topLevelBlocks: AppendBlockChildrenResponse['results'];
  appendedBlocks: AppendBlockChildrenResponse['results'];
  blockMappings: AppendedBlockMapping[];
  requestCount: number;
}

export class AppendBlocksDeepError extends Error {
  constructor(
    message: string,
    readonly cause: unknown,
    readonly partial: AppendBlocksDeepResult,
    readonly failedPath: number[],
  ) {
    super(message);
    this.name = 'AppendBlocksDeepError';
  }
}

const MAX_APPEND_CHILDREN = 100;
const MAX_PAYLOAD_BYTES = 500_000;

const DEFERRED_CHILDREN_BLOCK_TYPES = new Set([
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'heading_4',
  'bulleted_list_item',
  'numbered_list_item',
  'quote',
  'to_do',
  'toggle',
  'template',
  'callout',
  'synced_block',
  'column',
]);

export async function appendBlocksDeep(
  client: BlockChildrenAppendClient,
  parentId: string,
  blocks: Block[],
  options: AppendBlocksDeepOptions = {},
): Promise<AppendBlocksDeepResult> {
  const batchSize = normalizeBatchSize(options.batchSize);
  validateBlocksForAppend(blocks);
  const result: AppendBlocksDeepResult = {
    topLevelBlocks: [],
    appendedBlocks: [],
    blockMappings: [],
    requestCount: 0,
  };
  const resume = new Map<string, AppendedBlockMapping['block']>();
  const usedIds = new Set([blockIdKey(parentId)]);
  const position =
    options.position ??
    (options.after
      ? {type: 'after_block' as const, after_block: {id: options.after}}
      : undefined);
  if (position?.type === 'after_block')
    usedIds.add(blockIdKey(position.after_block.id));
  for (const mapping of options.resumeMappings ?? []) {
    let candidates = blocks;
    let target: Block | undefined;
    for (const index of mapping.path) {
      if (!Number.isInteger(index) || index < 0)
        throw new Error('Invalid resume path');
      target = candidates[index];
      if (!target) throw new Error('Resume path is outside the input tree');
      candidates =
        (getTypedBlockData(target, target.type!)?.children as Block[]) ?? [];
    }
    const key = mapping.path.join('.');
    const id = blockIdKey(mapping.block.id);
    if (
      !target ||
      !id ||
      usedIds.has(id) ||
      resume.has(key) ||
      ('type' in mapping.block && mapping.block.type !== target.type)
    )
      throw new Error('Invalid or duplicate resume mapping');
    usedIds.add(id);
    // Partial SDK responses may only contain an ID. The input tree still
    // identifies table parents and the corresponding inline row offset.
    resume.set(key, {
      ...mapping.block,
      type: target.type,
    } as AppendedBlockMapping['block']);
  }
  for (const key of resume.keys()) {
    const prefix = key.slice(0, key.lastIndexOf('.') + 1);
    const parent = resume.get(prefix.slice(0, -1));
    if (prefix && !parent)
      throw new Error('Resume mapping is missing its parent');
    const index = Number(key.slice(prefix.length));
    // A table's first row is created inline with its parent.
    const first = parent && 'type' in parent && parent.type === 'table' ? 1 : 0;
    if (index < first || (index > first && !resume.has(prefix + (index - 1))))
      throw new Error('Resume mappings must be a contiguous sibling prefix');
  }
  return appendBlocksDeepInternal(client, parentId, blocks, {
    position,
    batchSize,
    depth: 0,
    pathPrefix: [],
    pathOffset: 0,
    onAppend: options.onAppend,
    result,
    resume,
    usedIds,
    beforeAppend: options.beforeAppend,
  });
}

async function appendBlocksDeepInternal(
  client: BlockChildrenAppendClient,
  parentId: string,
  blocks: Block[],
  context: Required<Pick<AppendBlocksDeepOptions, 'batchSize'>> & {
    position?: AppendBlockChildrenParameters['position'];
    depth: number;
    pathPrefix: number[];
    pathOffset: number;
    onAppend?: AppendBlocksDeepOptions['onAppend'];
    result: AppendBlocksDeepResult;
    resume: Map<string, AppendedBlockMapping['block']>;
    usedIds: Set<string>;
    beforeAppend?: AppendBlocksDeepOptions['beforeAppend'];
  },
): Promise<AppendBlocksDeepResult> {
  const result = context.result;
  let position = context.position;

  for (let batchStart = 0; batchStart < blocks.length; ) {
    let batch = blocks.slice(batchStart, batchStart + context.batchSize);
    const firstPath = [...context.pathPrefix, batchStart + context.pathOffset];
    const known = context.resume.get(firstPath.join('.'));
    if (known) batch = batch.slice(0, 1);
    else {
      const nextKnown = batch.findIndex((_, index) =>
        context.resume.has(
          [...context.pathPrefix, batchStart + index + context.pathOffset].join(
            '.',
          ),
        ),
      );
      if (nextKnown > 0) batch = batch.slice(0, nextKnown);
    }
    while (
      batch.length > 1 &&
      (payloadBytes({children: batch.map(stripDeferredChildren), position}) >
        MAX_PAYLOAD_BYTES ||
        batch
          .map(stripDeferredChildren)
          .reduce((sum, block) => sum + inlineBlockCount(block), 0) > 1000)
    )
      batch = batch.slice(0, -1);
    const paths = batch.map((_, index) => [
      ...context.pathPrefix,
      batchStart + index + context.pathOffset,
    ]);
    try {
      const children = batch.map(stripDeferredChildren);
      if (payloadBytes({children, position}) > MAX_PAYLOAD_BYTES)
        throw new Error('Append payload exceeds 500KB');
      if (!known)
        await context.beforeAppend?.({parentId, position, children, paths});
      const response = known
        ? ({results: [known]} as AppendBlockChildrenResponse)
        : await client.blocks.children.append({
            block_id: parentId,
            // Keep official SDK clients assignable while its types lag heading_4.
            children: children as AppendBlockChildrenParameters['children'],
            position,
          });

      // Positioned appends can return existing siblings after the new prefix.
      const responseBlocks =
        (position?.type === 'start' || position?.type === 'after_block') &&
        Array.isArray(response.results)
          ? response.results.slice(0, batch.length)
          : response.results;
      assertCreatedBlocks(
        responseBlocks,
        batch.length,
        parentId,
        context.depth,
      );
      const created = responseBlocks.map((block, index) => {
        if (!known) {
          const id = blockIdKey(block.id);
          if (!id || context.usedIds.has(id))
            throw new Error(
              'Notion append returned an invalid or duplicate block ID',
            );
          context.usedIds.add(id);
        }
        if ('type' in block && block.type !== batch[index].type)
          throw new Error('Notion append returned an unexpected block type');
        return {
          ...block,
          type: batch[index].type,
        } as AppendedBlockMapping['block'];
      });

      if (!known) result.requestCount += 1;
      if (context.depth === 0) result.topLevelBlocks.push(...created);
      result.appendedBlocks.push(...created);
      result.blockMappings.push(
        ...created.map((block, index) => ({
          path: paths[index],
          block,
        })),
      );

      if (!known)
        await context.onAppend?.({
          parentId,
          depth: context.depth,
          inputCount: batch.length,
          paths,
          result: {
            ...response,
            results: created,
            has_more: false,
            next_cursor: null,
          },
        });

      const lastCreated = created.at(-1);
      position = lastCreated?.id
        ? {
            type: 'after_block',
            after_block: {id: lastCreated.id},
          }
        : undefined;

      for (const [index, originalBlock] of batch.entries()) {
        const createdBlock = created[index];
        const childBlocks = getDeferredChildren(originalBlock);

        if (!createdBlock?.id || !childBlocks.length) {
          continue;
        }

        await appendBlocksDeepInternal(client, createdBlock.id, childBlocks, {
          batchSize: context.batchSize,
          depth: context.depth + 1,
          pathPrefix: paths[index],
          pathOffset: originalBlock.type === 'table' ? 1 : 0,
          onAppend: context.onAppend,
          result,
          resume: context.resume,
          usedIds: context.usedIds,
          beforeAppend: context.beforeAppend,
        });
      }
      batchStart += batch.length;
    } catch (error) {
      if (error instanceof AppendBlocksDeepError) throw error;
      throw new AppendBlocksDeepError(
        error instanceof Error ? error.message : String(error),
        error,
        result,
        paths[0],
      );
    }
  }

  return result;
}

function assertCreatedBlocks(
  created: AppendBlockChildrenResponse['results'],
  expectedCount: number,
  parentId: string,
  depth: number,
): void {
  if (!Array.isArray(created) || created.length !== expectedCount) {
    const actualCount = Array.isArray(created) ? created.length : 'invalid';
    throw new Error(
      `Notion append response mismatch for parent ${parentId} at depth ${depth}: expected ${expectedCount} blocks, received ${actualCount}`,
    );
  }

  created.forEach((createdBlock, index) => {
    if (!createdBlock?.id) {
      throw new Error(
        `Notion append response missing id for parent ${parentId} at depth ${depth}, index ${index}`,
      );
    }
  });
}

function normalizeBatchSize(batchSize?: number): number {
  if (batchSize === undefined) {
    return MAX_APPEND_CHILDREN;
  }

  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer');
  }

  return Math.min(batchSize, MAX_APPEND_CHILDREN);
}

function getDeferredChildren(block: Block): Block[] {
  const blockType = block.type;

  if (blockType === 'table')
    return (
      (getTypedBlockData(block, blockType)?.children as Block[]) ?? []
    ).slice(1);

  if (!blockType || !DEFERRED_CHILDREN_BLOCK_TYPES.has(blockType)) {
    return [];
  }

  const data = getTypedBlockData(block, blockType);
  const children = data?.children;

  return Array.isArray(children) ? [...(children as Block[])] : [];
}

function stripDeferredChildren(block: Block): Block {
  const blockType = block.type;

  if (blockType === 'table') {
    const data = getTypedBlockData(block, blockType)!;
    return {
      ...block,
      table: {...data, children: (data.children as Block[]).slice(0, 1)},
    } as Block;
  }

  if (!blockType || !DEFERRED_CHILDREN_BLOCK_TYPES.has(blockType)) {
    return block;
  }

  const data = getTypedBlockData(block, blockType);

  if (!data || !('children' in data)) {
    return block;
  }

  const nextData = {...data} as Record<string, unknown>;
  delete nextData.children;

  return {
    ...block,
    [blockType]: nextData,
  } as Block;
}

function payloadBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/** Validate the entire tree before the first append, including deferred descendants. */
export function validateBlocksForAppend(blocks: Block[]): void {
  for (const block of blocks) {
    const type = block.type;
    if (!type) throw new Error('Block type is missing');
    const data = getTypedBlockData(block, type);
    if (type === 'table') {
      const rows = data?.children as Block[] | undefined;
      if (
        !rows?.length ||
        !Number.isInteger(data?.table_width) ||
        Number(data?.table_width) < 1
      )
        throw new Error(
          'A table requires at least one row and a positive width',
        );
      for (const row of rows) {
        const cells = getTypedBlockData(row, 'table_row')?.cells;
        if (!Array.isArray(cells) || cells.length !== data?.table_width)
          throw new Error('Table row width does not match table_width');
      }
      validateBlocksForAppend(rows);
    } else if (Array.isArray(data?.children))
      validateBlocksForAppend(data.children as Block[]);
    validateValue(stripDeferredChildren(block));
    if (inlineBlockCount(stripDeferredChildren(block)) > 1000)
      throw new Error('A block exceeds the 1000 inline block limit');
    // Reserve the maximum position/parent IDs before writing any descendants.
    if (
      payloadBytes({
        children: [stripDeferredChildren(block)],
        position: {type: 'after_block', after_block: {id: '0'.repeat(36)}},
      }) > MAX_PAYLOAD_BYTES
    )
      throw new Error(
        'A block cannot fit within the 500KB append payload limit',
      );
  }
}

function inlineBlockCount(block: Block, depth = 0): number {
  if (depth > 2)
    throw new Error('Inline children exceed the two-level nesting limit');
  const children = getTypedBlockData(block, block.type!)?.children;
  return (
    1 +
    (Array.isArray(children)
      ? (children as Block[]).reduce(
          (sum, child) => sum + inlineBlockCount(child, depth + 1),
          0,
        )
      : 0)
  );
}

function validateValue(value: unknown, key = ''): void {
  if (Array.isArray(value)) {
    if (value.length > 100)
      throw new Error(`${key || 'Array'} exceeds the 100 element limit`);
    value.forEach(item => validateValue(item, key));
  } else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([name, item]) => validateValue(item, name));
  } else if (typeof value === 'string') {
    const limit =
      key === 'expression'
        ? 1000
        : ['content', 'url'].includes(key)
          ? 2000
          : undefined;
    if (limit && value.length > limit)
      throw new Error(`${key} exceeds the ${limit} character limit`);
  }
}

function getTypedBlockData(
  block: Block,
  blockType: string,
): Record<string, unknown> | undefined {
  const data = (block as Record<string, unknown>)[blockType];
  return data && typeof data === 'object'
    ? (data as Record<string, unknown>)
    : undefined;
}
