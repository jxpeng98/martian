import type {Block} from '../notion/index.js';
import type {SyncNode, SyncDocument} from './types.js';

export interface BlockBaseline {
  rootKeys: string[];
  nodes: Record<string, SyncBlockRecord>;
}

export interface SyncBlockRecord {
  syncKey: string;
  blockId: string;
  blockType: string;
  nodeType: SyncNode['nodeType'];
  childKeys: string[];
  contentHash: string;
  explicitKey?: string;
  matchText?: string;
}

export interface MappedBlockDocument {
  sync: SyncDocument;
  blocksByKey: Record<string, Block>;
  incrementalSafe: boolean;
  unsafeReason?: string;
}

interface CurrentBlockOperation {
  syncKey: string;
  parentKey?: string;
}

export type BlockOperation =
  | (CurrentBlockOperation & {
      type: 'keep';
      previousKey: string;
      blockId: string;
    })
  | (CurrentBlockOperation & {
      type: 'patch';
      previousKey: string;
      blockId: string;
      block: Block;
    })
  | {
      type: 'delete';
      previousKey: string;
      blockId: string;
    }
  | (CurrentBlockOperation & {
      type: 'append';
      siblingKeys?: string[];
      block: Block;
    })
  | (CurrentBlockOperation & {
      type: 'replace';
      previousKey: string;
      blockId: string;
      block: Block;
    });

export interface BlockDiffResult {
  operations: BlockOperation[];
  requiresFullReplace: boolean;
  reason?: string;
}

const PATCHABLE_BLOCK_TYPES = new Set([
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
  'callout',
  'image',
  'pdf',
  'file',
  'bookmark',
  'embed',
  'video',
  'audio',
  'code',
  'equation',
]);

export function diffBlocks(
  previous: BlockBaseline | undefined,
  payload: MappedBlockDocument,
): BlockDiffResult {
  const diagnostic = payload.sync.diagnostics.find(
    item => item.level === 'error',
  );
  if (diagnostic || !payload.incrementalSafe) {
    return {
      operations: [],
      requiresFullReplace: true,
      reason:
        diagnostic?.message ??
        payload.unsafeReason ??
        'Rendered blocks cannot be mapped safely to sync nodes.',
    };
  }

  const writes: BlockOperation[] = [];
  const deletes: BlockOperation[] = [];
  let failure: string | undefined;

  function visit(oldKeys: string[], current: SyncNode[]): void {
    const old = oldKeys.map(key => previous?.nodes[key]);
    const missing = old.findIndex(record => !record);
    if (missing !== -1) {
      failure = `Stored sync node ${oldKeys[missing]} is missing.`;
      return;
    }

    const records = old as SyncBlockRecord[];
    const matches = matchSiblings(records, current, payload);
    const retained = new Set(matches.values());
    for (const node of current) {
      const block = payload.blocksByKey[node.syncKey];
      if (!block || typeof block.type !== 'string') {
        failure = `Rendered block is missing for ${node.syncKey}.`;
        return;
      }
      const oldIndex = matches.get(node.syncKey);
      const prior = oldIndex === undefined ? undefined : records[oldIndex];
      const target = {syncKey: node.syncKey, parentKey: node.parentKey};
      if (!prior) {
        writes.push({type: 'append', ...target, block});
        continue;
      }
      const existing = {previousKey: prior.syncKey, blockId: prior.blockId};
      if (
        compatible(prior, node, block.type) &&
        prior.contentHash === node.contentHash
      ) {
        writes.push({type: 'keep', ...target, ...existing});
      } else if (
        compatible(prior, node, block.type) &&
        PATCHABLE_BLOCK_TYPES.has(block.type)
      ) {
        writes.push({type: 'patch', ...target, ...existing, block});
      } else {
        writes.push({type: 'replace', ...target, ...existing, block});
        continue;
      }
      visit(prior.childKeys, node.children);
      if (failure) return;
    }

    records.forEach((record, i) => {
      if (!retained.has(i))
        deletes.push({
          type: 'delete',
          previousKey: record.syncKey,
          blockId: record.blockId,
        });
    });
  }

  visit(previous?.rootKeys ?? [], payload.sync.root);
  return failure
    ? {operations: [], requiresFullReplace: true, reason: failure}
    : {operations: [...writes, ...deletes], requiresFullReplace: false};
}

function matchSiblings(
  old: SyncBlockRecord[],
  current: SyncNode[],
  payload: MappedBlockDocument,
): Map<string, number> {
  const candidates = new Map<number, number>();
  const claimed = new Set<number>();
  const matchUnique = (
    before: Array<string | undefined>,
    after: Array<string | undefined>,
  ) => {
    const oldUnique = uniqueIndices(before);
    for (const [key, newIndex] of uniqueIndices(after)) {
      const oldIndex = oldUnique.get(key);
      if (
        oldIndex !== undefined &&
        !claimed.has(oldIndex) &&
        !candidates.has(newIndex)
      ) {
        claimed.add(oldIndex);
        candidates.set(newIndex, oldIndex);
      }
    }
  };
  matchUnique(
    old.map(node => node.explicitKey),
    current.map(node => node.identity.explicitKey),
  );
  matchUnique(
    old.map(node => `${node.blockType}:${node.contentHash}`),
    current.map(
      node => `${payload.blocksByKey[node.syncKey]?.type}:${node.contentHash}`,
    ),
  );
  matchUnique(
    old.map(node => baseKey(node.syncKey)),
    current.map(node => baseKey(node.identity.semanticKey)),
  );

  const anchors = inOrderAnchors([...candidates].sort(([a], [b]) => a - b));
  const matches = new Map<string, number>();
  let oldStart = 0;
  let newStart = 0;

  for (const [newAnchor, oldAnchor] of [
    ...anchors,
    [current.length, old.length],
  ]) {
    const oldGap = old
      .slice(oldStart, oldAnchor)
      .map((_, index) => oldStart + index)
      .filter(index => !claimed.has(index));
    const newGap = current
      .slice(newStart, newAnchor)
      .map((_, index) => newStart + index)
      .filter(index => !candidates.has(index));
    const compatiblePair = (a: number, b: number) =>
      compatible(
        old[a],
        current[b],
        payload.blocksByKey[current[b].syncKey]?.type,
      );
    // A single type change is still represented as a replace, so its old ID is removed after the new block lands.
    const aligned =
      oldGap.length === 1 && newGap.length === 1
        ? [[oldGap[0], newGap[0]]]
        : alignByType(oldGap, newGap, (a, b) =>
            compatiblePair(a, b) ? similarity(old[a], current[b]) : undefined,
          );
    for (const [a, b] of aligned) matches.set(current[b].syncKey, a);
    if (newAnchor < current.length)
      matches.set(current[newAnchor].syncKey, oldAnchor);
    oldStart = oldAnchor + 1;
    newStart = newAnchor + 1;
  }
  return matches;
}

function uniqueIndices(keys: Array<string | undefined>): Map<string, number> {
  const unique = new Map<string, number>();
  const repeated = new Set<string>();
  keys.forEach((key, index) => {
    if (key === undefined || repeated.has(key)) return;
    if (unique.delete(key)) repeated.add(key);
    else unique.set(key, index);
  });
  return unique;
}

function baseKey(key: string): string {
  return key
    .replace(/@remote-[^@]+$/, '')
    .replace(/@(?:L\d+C\d+|[\d.]+)$/, '')
    .replace(/~\d+$/, '');
}

// Candidate keys are one-to-one, so their longest common subsequence is
// the longest increasing subsequence of old positions in new sibling order.
function inOrderAnchors(
  pairs: Array<[number, number]>,
): Array<[number, number]> {
  const tails: number[] = [];
  const ancestors: number[] = [];
  for (let index = 0; index < pairs.length; index++) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (pairs[tails[middle]][1] < pairs[index][1]) low = middle + 1;
      else high = middle;
    }
    ancestors[index] = low === 0 ? -1 : tails[low - 1];
    tails[low] = index;
  }
  const anchors: Array<[number, number]> = [];
  for (
    let index = tails[tails.length - 1] ?? -1;
    index >= 0;
    index = ancestors[index]
  ) {
    anchors.push(pairs[index]);
  }
  return anchors.reverse();
}

function compatible(
  old: SyncBlockRecord,
  node: SyncNode,
  blockType: unknown,
): boolean {
  return old.nodeType === node.nodeType && old.blockType === blockType;
}

function similarity(old: SyncBlockRecord, node: SyncNode): number {
  if (old.contentHash === node.contentHash) return 1;
  const prior = old.matchText ?? old.syncKey.split('/').pop() ?? '';
  const current = node.identity.plainText?.slice(0, 256) ?? '';
  const length = Math.min(prior.length, current.length);
  let prefix = 0;
  while (prefix < length && prior[prefix] === current[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < length - prefix &&
    prior[prior.length - suffix - 1] === current[current.length - suffix - 1]
  )
    suffix++;
  return (2 * (prefix + suffix)) / (prior.length + current.length || 1);
}

// Weighted LCS. One additional match outweighs all text similarity scores.
// Reconstruct by splitting at a midpoint, so even long gaps use linear memory.
function alignByType(
  before: number[],
  after: number[],
  similarityAt: (beforeIndex: number, afterIndex: number) => number | undefined,
): Array<[number, number]> {
  if (!before.length || !after.length) return [];
  const matchWeight = Math.min(before.length, after.length) + 1;
  const score = (a: number, b: number) => {
    const likeness = similarityAt(a, b);
    return likeness === undefined ? 0 : matchWeight + likeness;
  };
  const row = (left: number[], right: number[]): Float64Array => {
    let prior = new Float64Array(right.length + 1);
    let next = new Float64Array(right.length + 1);
    for (const a of left) {
      for (let j = 0; j < right.length; j++) {
        next[j + 1] = Math.max(
          next[j],
          prior[j + 1],
          prior[j] + score(a, right[j]),
        );
      }
      [prior, next] = [next, prior];
    }
    return prior;
  };
  const pairs: Array<[number, number]> = [];
  const visit = (left: number[], right: number[]) => {
    if (!left.length || !right.length) return;
    if (left.length === 1) {
      let best = 0;
      let index = -1;
      right.forEach((b, i) => {
        const value = score(left[0], b);
        if (value > best) {
          best = value;
          index = i;
        }
      });
      if (index >= 0) pairs.push([left[0], right[index]]);
      return;
    }

    const middle = left.length >>> 1;
    const first = left.slice(0, middle);
    const second = left.slice(middle);
    const head = row(first, right);
    const tail = row(second.slice().reverse(), right.slice().reverse());
    let split = 0;
    for (let i = 1; i <= right.length; i++) {
      if (
        head[i] + tail[right.length - i] >
        head[split] + tail[right.length - split]
      )
        split = i;
    }
    visit(first, right.slice(0, split));
    visit(second, right.slice(split));
  };
  visit(before, after);
  return pairs;
}
