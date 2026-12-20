import {describe, expect, it} from 'vitest';
import {
  diffBlocks,
  hashContent,
  markdownToBlocksWithSync,
  type SyncBlockRecord,
} from '../src/index.js';

const short = 'https://example.org/a.png';
const long = 'https://example.org/' + 'z'.repeat(270) + '.png';
const image = (caption: string, url: string) =>
  '![' + caption + '](' + url + ')';

function mapped(source: string, legacy = false) {
  const {sync, blocks} = markdownToBlocksWithSync(source, {
    sync: {extendedSyntax: true},
  });
  const nodes: Record<string, SyncBlockRecord> = {};
  const blocksByKey = Object.fromEntries(
    sync.root.map((node, i) => {
      const text = node.identity.plainText;
      nodes[node.syncKey] = {
        syncKey: node.syncKey,
        blockId: String(i + 1),
        blockType: blocks[i].type!,
        nodeType: node.nodeType,
        contentHash: node.contentHash,
        childKeys: [],
        matchText: text?.slice(0, 256),
        imageRefHash:
          !legacy && node.nodeType === 'image' ? hashContent(text) : undefined,
      };
      return [node.syncKey, blocks[i]];
    }),
  );
  return {
    sync,
    blocksByKey,
    nodes,
    rootKeys: sync.root.map(n => n.syncKey),
    incrementalSafe: true,
  };
}

type Doc = ReturnType<typeof mapped>;
function verify(before: Doc, after: Doc, ids: number[] | null) {
  const diff = diffBlocks(before, after);
  if (!ids) {
    expect(diff).toMatchObject({
      requiresFullReplace: true,
      operations: [],
      reason: expect.stringMatching(/Ambiguous/),
    });
    return;
  }
  expect(diff.requiresFullReplace).toBe(false);
  const writes = diff.operations.filter(op => op.type !== 'delete');
  expect(
    writes.map(op =>
      op.type === 'append'
        ? 0
        : op.type === 'replace'
          ? -1
          : Number(op.blockId),
    ),
  ).toEqual(ids);
  const kept = new Set(ids);
  expect(
    diff.operations
      .filter(op => op.type === 'delete')
      .map(op => Number(op.blockId)),
  ).toEqual(before.rootKeys.map((_, i) => i + 1).filter(id => !kept.has(id)));
}

function insert<T>(a: T[], index: number, value: T) {
  const b = a.slice();
  b.splice(index, 0, value);
  return b;
}

for (const [name, url, legacy] of [
  ['ordinary', short, true],
  ['truncated snapshot', long, true],
  ['full reference digest', long, false],
] as const) {
  describe(name, () => {
    const doc = (rows: string[]) =>
      mapped(
        rows
          .map(x => (x.startsWith('@') ? x.slice(1) : image(x, url)))
          .join('\n\n'),
        legacy,
      );
    for (let n = 2; n <= 5; n++) {
      const a = 'ABCDE'.slice(0, n).split('');
      const ids = a.map((_, i) => i + 1);
      const before = doc(a);
      const same = doc(a.map(() => ''));
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          it('swaps ' + n + ' / ' + i + ' / ' + j, () => {
            const b = a.slice();
            [b[i], b[j]] = [b[j], b[i]];
            verify(before, doc(b), ids);
          });
        }
        it('clears ' + n + ' / ' + i, () =>
          verify(before, doc(a.map((x, k) => (k === i ? '' : x))), ids),
        );
        it('edits identical copies ' + n + ' / ' + i, () =>
          verify(same, doc(a.map((_, k) => (k === i ? 'new' : ''))), ids),
        );
        it('deletes ' + n + ' / ' + i, () =>
          verify(
            before,
            doc(a.filter((_, k) => k !== i)),
            ids.filter((_, k) => k !== i),
          ),
        );
        for (let j = 0; j <= n; j++) {
          it('edits ' + n + ' / ' + i + ' while inserting at ' + j, () => {
            const changed = a.map((x, k) => (i === k ? 'Changed' : x));
            const target = doc(insert(changed, j, 'New'));
            const next = insert(ids, j, 0);
            const ambiguous = j === i || j === i + 1;
            verify(before, target, ambiguous ? null : next);
            if (ambiguous) {
              const partial = doc(changed);
              verify(before, partial, ids);
              verify(partial, target, next);
            }
          });
        }
      }
      for (let j = 0; j <= n; j++)
        it('inserts ' + n + ' / ' + j, () =>
          verify(before, doc(insert(a, j, 'New')), insert(ids, j, 0)),
        );
    }
    it('preserves unaffected section IDs when the overall count is unchanged', () => {
      verify(
        doc(['@One', 'A', '@Two', 'B', '@Three', 'C']),
        doc(['@One', '@Two', 'B', '@Three', 'C', 'New']),
        [1, 3, 4, 5, 6, 0],
      );
    });
  });
}

it('keeps long references with a common prefix distinct after snapshot reload', () => {
  const urls = [long + '?file=1', long + '?file=2'];
  const body = (captions: string[], legacy = false) =>
    mapped(captions.map((x, i) => image(x, urls[i % 2])).join('\n\n'), legacy);
  const old = ['A', 'X', 'B', 'Y'],
    next = ['B', 'Y', 'A', 'X'];
  verify(body(old), body(next), [1, 2, 3, 4]);
  verify(body(old, true), body(old), [1, 2, 3, 4]);
  verify(body(old, true), body(next), null);
});

it('only accepts unambiguous alignments of identical adjacent images', () => {
  const doc = (...labels: string[]) =>
    mapped(labels.map(x => image(x, long)).join('\n\n'));
  verify(doc('A', 'A'), doc('X', 'A', 'A'), [0, 1, 2]);
  verify(doc('A', 'A', 'X'), doc('A', 'A'), [1, 2]);
  verify(doc('A', 'A'), doc('A', 'A', 'A'), null);
});

it.each([100, 500, 1000])('keeps all %i image IDs during sparse changes', n => {
  const rows = Array.from({length: n}, (_, i) => image('caption ' + i, short));
  const before = mapped(rows.join('\n\n'));
  const after = mapped(
    rows
      .map((x, i) => (i % 37 === 0 ? image('updated ' + i, short) : x))
      .join('\n\n'),
  );
  verify(
    before,
    after,
    rows.map((_, i) => i + 1),
  );
  expect(
    diffBlocks(after, after).operations.every(op => op.type === 'keep'),
  ).toBe(true);
});

it('preserves stable sections across a reproducible sequence of mixed edits', () => {
  let seed = 140;
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const labels: Array<string | undefined> = Array.from({length: 12}, (_, i) =>
    String(i),
  );
  const render = () =>
    labels.flatMap((label, i) => [
      {key: 'heading' + i, text: '## Section ' + i},
      ...(label === undefined
        ? []
        : [{key: 'image' + i, text: image(label, long)}]),
    ]);
  let rows = render();
  let previous = mapped(rows.map(r => r.text).join('\n\n'));
  for (let step = 0; step < 60; step++) {
    const old = new Map(rows.map((row, i) => [row.key, i + 1]));
    for (let k = 0; k < 3; k++)
      labels[pick(labels.length)] = pick(3) === 0 ? undefined : String(pick(4));
    rows = render();
    const next = mapped(rows.map(r => r.text).join('\n\n'));
    verify(
      previous,
      next,
      rows.map(r => old.get(r.key) ?? 0),
    );
    previous = next;
  }
});
