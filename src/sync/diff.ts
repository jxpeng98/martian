import {hashContent} from './identity.js';
import {blockIdKey} from '../notion/block-id.js';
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
  imageRefHash?: string;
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
  reasonCode?: 'ambiguous-images';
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

  // Check the complete stored tree, including subtrees that will be
  // removed. A reused ID could otherwise be both retained and deleted.
  if (previous) {
    const ids = new Set<string>();
    const pending = [...previous.rootKeys];
    while (pending.length) {
      const key = pending.pop()!;
      const record = previous.nodes[key];
      const id = record && blockIdKey(record.blockId);
      if (
        !id ||
        ids.has(id) ||
        record.syncKey !== key ||
        !Array.isArray(record.childKeys)
      ) {
        return {
          operations: [],
          requiresFullReplace: true,
          reason: 'Missing or duplicate stored block mapping.',
        };
      }
      ids.add(id);
      for (const child of record.childKeys) pending.push(child);
    }
  }
  const writes: BlockOperation[] = [];
  const deletes: BlockOperation[] = [];
  let failure: string | undefined;
  let reasonCode: BlockDiffResult['reasonCode'];

  function visit(oldKeys: string[], current: SyncNode[]): void {
    const records = oldKeys.map(key => previous!.nodes[key]);
    const matches = matchSiblings(records, current, payload);
    if (!matches) {
      reasonCode = 'ambiguous-images';
      failure =
        'Ambiguous repeated images. Sync caption edits separately from inserting or removing copies.';
      return;
    }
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
    ? {
        operations: [],
        requiresFullReplace: true,
        reason: failure,
        ...(reasonCode && {reasonCode}),
      }
    : {operations: [...writes, ...deletes], requiresFullReplace: false};
}

function matchSiblings(
  old: SyncBlockRecord[],
  current: SyncNode[],
  payload: MappedBlockDocument,
): Map<string, number> | undefined {
  const reserved = new Set<number>();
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
        !reserved.has(newIndex) &&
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
  // Match stable non-image landmarks before considering captions. An equal
  // total count can hide a deletion in one section and insertion in another.
  if (current.some(n => n.render.type === 'asset' && n.render.caption)) {
    matchUnique(
      old.map(n =>
        n.blockType === 'image' ? undefined : n.blockType + ':' + n.contentHash,
      ),
      current.map(n =>
        n.nodeType === 'image'
          ? undefined
          : payload.blocksByKey[n.syncKey]?.type + ':' + n.contentHash,
      ),
    );
    const boundaries = inOrderAnchors(
      [...candidates].sort(([a], [b]) => a - b),
    );
    const urls = current.map(n =>
      n.render.type === 'asset' && n.render.caption
        ? n.identity.plainText
        : undefined,
    );
    const prefixes = new Map<string, string | null>();
    const refs = urls.map(url => {
      if (!url) return;
      const ref = hashContent(url);
      const prefix = url.slice(0, 256);
      prefixes.set(
        prefix,
        prefixes.has(prefix) && prefixes.get(prefix) !== ref ? null : ref,
      );
      return ref;
    });
    const prior = old.map(n => {
      if (n.blockType !== 'image' || !n.matchText) return n.imageRefHash;
      return (
        n.imageRefHash ??
        (n.matchText.length === 256
          ? prefixes.get(n.matchText)
          : hashContent(n.matchText))
      );
    });
    // Legacy snapshots kept only 256 characters. When that prefix collides,
    // upgrade only an unchanged sequence, never guess from the prefix alone.
    if (prior.includes(null)) {
      if (
        old.length !== current.length ||
        old.some((n, i) => n.contentHash !== current[i].contentHash)
      )
        return;
      prior.forEach((ref, i) => {
        if (ref === null) prior[i] = refs[i];
      });
    }
    const repeated = new Set<string>();
    for (const values of [prior, refs]) {
      const seen = new Set<string>();
      for (const ref of values) {
        if (!ref) continue;
        if (seen.has(ref)) repeated.add(ref);
        seen.add(ref);
      }
    }
    const groups = (values: Array<string | null | undefined>, side: 0 | 1) => {
      const result = new Map<string, number[]>();
      let section = 0;
      values.forEach((ref, i) => {
        while (section < boundaries.length && boundaries[section][side] < i)
          section++;
        if (
          !ref ||
          !repeated.has(ref) ||
          (side ? claimed.has(i) : candidates.has(i))
        )
          return;
        const key = section + ':' + ref;
        const indices = result.get(key) ?? [];
        indices.push(i);
        result.set(key, indices);
      });
      return result;
    };
    const before = groups(prior, 1);
    const after = groups(refs, 0);
    for (const indices of before.values())
      for (const i of indices) claimed.add(i);
    for (const [key, indices] of after) {
      for (const i of indices) reserved.add(i);
      const previous = before.get(key) ?? [];
      const pairs = imagePairs(
        previous.map(i => old[i].contentHash),
        indices.map(i => current[i].contentHash),
      );
      if (!pairs) return;
      for (const [a, b] of pairs) candidates.set(indices[b], previous[a]);
    }
  }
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
      .filter(index => !reserved.has(index) && !candidates.has(index));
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

// Unchanged, unique captions bound independent runs. If a run both changes
// length and has unmatched images on each side, there is no trustworthy ID.
function imagePairs(
  before: string[],
  after: string[],
): Array<[number, number]> | undefined {
  const anchors: Array<[number, number]> = [];
  if (before.length !== after.length) {
    const positions = uniqueIndices(before);
    for (const [key, b] of uniqueIndices(after)) {
      const a = positions.get(key);
      if (a === undefined) continue;
      if (anchors.length && anchors[anchors.length - 1][0] >= a) return;
      anchors.push([a, b]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let left = 0,
    right = 0;
  for (const [a, b] of [...anchors, [before.length, after.length]]) {
    if (a - left === b - right) {
      while (left < a) pairs.push([left++, right++]);
    } else {
      // Repeated unchanged captions may still have one unique alignment
      // (A,A -> X,A,A). The earliest and latest embeddings must agree.
      const inserting = a - left < b - right;
      const small = inserting ? before.slice(left, a) : after.slice(right, b);
      const large = inserting ? after.slice(right, b) : before.slice(left, a);
      const last = new Array<number>(small.length);
      let j = large.length;
      for (let i = small.length - 1; i >= 0; i--) {
        while (--j >= 0 && large[j] !== small[i]) continue;
        if (j < 0) return;
        last[i] = j;
      }
      j = 0;
      for (let i = 0; i < small.length; i++, j++) {
        while (large[j] !== small[i]) j++;
        if (last[i] !== j) return;
        pairs.push(inserting ? [left + i, right + j] : [left + j, right + i]);
      }
    }
    if (a < before.length) pairs.push([a, b]);
    left = a + 1;
    right = b + 1;
  }
  return pairs;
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
