import {describe, it, expect} from 'vitest';
import assert from 'node:assert/strict';
import {
  analyzeMarkdown,
  equivalentMarkdown,
  hasUnknownBlock,
  markdownBudget,
  planMarkdownEdit,
  segmentMarkdown,
  toNotionEnhancedMarkdown,
} from '../src/markdown-api.js';
import {
  type Block,
  markdownToBlocksWithSync,
  markdownToSyncDocument,
  syncDocumentToBlocks,
  diffBlocks,
} from '../src/blocks.js';
import {markdownLiteralRanges, stripObsidianComments} from '../src/core.js';
import {
  appendBlocksDeep,
  validateBlocksForAppend,
} from '../src/notion/upload.js';
import {bulletedListItem, paragraph, richText} from '../src/notion/index.js';

describe('validate before any network writes', () => {
  function recordingClient() {
    let calls = 0;
    const client = {
      blocks: {
        children: {
          append: () => {
            calls++;
            return Promise.reject(new Error('unexpected network write'));
          },
        },
      },
    };
    return {client, requests: () => calls};
  }
  it.each([0, -1, 1.5, Infinity, NaN])(
    'rejects batch size %s',
    async batchSize => {
      const {client, requests} = recordingClient();
      await expect(
        appendBlocksDeep(client, 'page', [paragraph([])], {batchSize}),
      ).rejects.toThrow('batchSize');
      expect(requests()).toBe(0);
    },
  );
  it.each([1, 2, 4, 8])(
    'preflights the last child at depth %i before sending the first batch',
    async depth => {
      let block: Block = paragraph([richText('x'.repeat(2001))]);
      for (let i = 0; i < depth; i++) block = bulletedListItem([], [block]);
      const {client, requests} = recordingClient();
      const input = [...Array.from({length: 101}, () => paragraph([])), block];
      await expect(appendBlocksDeep(client, 'page', input)).rejects.toThrow(
        '2000',
      );
      expect(requests()).toBe(0);
    },
  );
  it('rejects invalid array sizes independently of text length', () => {
    const runs = Array.from({length: 100}, () => richText('x'));
    validateBlocksForAppend([paragraph(runs)]);
    expect(() =>
      validateBlocksForAppend([paragraph([...runs, richText('y')])]),
    ).toThrow('100 element');
  });
  it('returns zero requests when there is nothing to upload', async () => {
    const {client, requests} = recordingClient();
    expect(await appendBlocksDeep(client, 'page', [])).toMatchObject({
      requestCount: 0,
      blockMappings: [],
    });
    expect(requests()).toBe(0);
  });
});

// Replay each search on the current text. Avoid String.replace replacement
// patterns: $&, $1 etc. in the user's note must remain literal.
function replay(before: string, after: string) {
  const plan = planMarkdownEdit(before, after);
  if (!plan) {
    assert.equal(before, after);
    return;
  }
  function unique(s: string, target: string) {
    const at = s.indexOf(target);
    assert(
      target.length && at >= 0 && at === s.lastIndexOf(target),
      'ambiguous search',
    );
    return at;
  }
  let result = before;
  if (plan.type === 'insert_content') {
    const {content, position} = plan.insert_content;
    if (position.type === 'before_content') {
      const at = unique(before, position.anchor);
      result = before.slice(0, at) + content + '\n\n' + before.slice(at);
    } else
      result =
        position.type === 'end'
          ? before + '\n\n' + content
          : content + (before ? '\n\n' + before : '');
  } else {
    const edits = plan.update_content.content_updates;
    assert(edits.length > 0 && edits.length <= 50);
    for (const {old_str, new_str} of edits) {
      const at = unique(result, old_str);
      result =
        result.slice(0, at) + new_str + result.slice(at + old_str.length);
    }
  }
  assert.equal(result, after);
}

describe('standalone edit plans', () => {
  const tokens = [
    '甲',
    '甲乙',
    '甲',
    'é',
    'e\u0301',
    '🌲',
    '👩‍💻',
    'same',
    'same',
    '2',
    '12',
    '👋🏾',
    'END',
    '',
  ];
  // Each run is reproducible and includes duplicate text and substring matches.
  it.each(['insert', 'remove', 'replace', 'swap', 'two changes', 'combined'])(
    'replays 400 %s cases',
    kind => {
      let seed = 123456789;
      function pick(n: number) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return Math.floor((seed / 4294967296) * n);
      }
      for (let i = 0; i < 400; i++) {
        const a = Array.from(
          {length: 3 + pick(15)},
          () => tokens[pick(tokens.length)],
        );
        const b = a.slice(),
          at = pick(b.length),
          last = b.length - 1;
        switch (kind) {
          case 'insert':
            b.splice(pick(b.length + 1), 0, 'new', tokens[pick(tokens.length)]);
            break;
          case 'remove':
            b.splice(at, 1 + pick(4));
            break;
          case 'replace':
            b[at] = '変更 ' + i;
            break;
          case 'swap':
            [b[at], b[last]] = [b[last], b[at]];
            break;
          case 'two changes':
            b[0] = 'first';
            b[last] = 'last';
            break;
          default:
            b.splice(at, 1, 'new', 'same');
            b.shift();
            b.push('END');
        }
        replay(a.join('\n\n'), b.join('\n\n'));
      }
    },
  );
  it.each([49, 50, 51, 120])(
    'respects the search limit with %i separate edits',
    count => {
      const make = (label: string) =>
        Array.from(
          {length: count},
          (_, i) => label + '[' + i + ']\n\nKeep[' + i + ']',
        ).join('\n\n');
      replay(make('old'), make('updated'));
    },
  );
  it.each(['$& $1 $$', '`a $&`', 'C:\\temp\\file', '😀\u200d🚀', 'a\r\nb', ''])(
    'round-trips literal replacement %j',
    value => {
      replay('one\n\nmiddle\n\nthree', value + '\n\nmiddle\n\n新');
    },
  );
});

describe('standalone conversion', () => {
  it.each([
    '`%%code%%`',
    '``a ` %%text%%``',
    '~~~txt\n%%inside%%\n~~~',
    '$$\nx %% y %%\n$$',
    '`\uE000B0; ==x== ^id`',
  ])('keeps literal %j after private comments and multibyte text', literal => {
    const md = '🌲%%private%%\n\n' + literal + '\n\n终';
    expect(markdownLiteralRanges(md).map(([a, b]) => md.slice(a, b))).toEqual([
      literal,
    ]);
    expect(stripObsidianComments(md)).toBe(md.replace('%%private%%', ''));
    expect(toNotionEnhancedMarkdown(md)).toBe(md.replace('%%private%%', ''));
  });
  it.each([
    ['# 标题\r\n\r\n中文', 'heading_1'],
    ['- [x] 完了', 'to_do'],
    ['> 记录', 'quote'],
    ['1. abc\n   1. sub', 'numbered_list_item'],
    ['---', 'divider'],
    ['$$\nx^2\n$$', 'equation'],
    ['~~~js\nalert(1)\n~~~', 'code'],
    ['| 列 A | 列 B |\n| --- | --- |\n| a | b |', 'table'],
    ['![图](https://example.org/a.png)', 'image'],
    ['链接 [中文](https://example.org)', 'paragraph'],
  ])('agrees across the combined and two-step APIs for %j', (md, type) => {
    const sync = markdownToSyncDocument(md, {identityVersion: 2});
    const blocks = syncDocumentToBlocks(sync);
    expect(blocks[0].type).toBe(type);
    const snapshot = JSON.stringify(sync);
    expect(markdownToBlocksWithSync(md, {sync: {identityVersion: 2}})).toEqual({
      blocks,
      sync,
    });
    validateBlocksForAppend(blocks);
    expect(syncDocumentToBlocks(sync)).toEqual(blocks);
    expect(JSON.stringify(sync)).toBe(snapshot);
  });
  it.each(['^duplicate', '^a-b', '^123'])(
    'refuses to edit ambiguous IDs %s',
    id => {
      const sync = markdownToSyncDocument('First ' + id + '\n\nSecond ' + id, {
        identityVersion: 2,
      });
      expect(
        diffBlocks(undefined, {sync, blocksByKey: {}, incrementalSafe: true}),
      ).toMatchObject({requiresFullReplace: true, operations: []});
    },
  );
  it.each(['<unknown />', '<unknown url="x"/>', '<UNKNOWN>'])(
    'detects lost content outside literals: %s',
    marker => {
      const code = '```md\n' + marker + '\n```';
      expect(hasUnknownBlock(code)).toBe(false);
      expect(hasUnknownBlock(code + '\n\n' + marker)).toBe(true);
      expect(analyzeMarkdown(marker).requiresBlocks).toBe(true);
    },
  );
  it.each([
    ['- [x] ok', '- [ ] ok'],
    ['a 🏳️‍🌈', 'a 🏳️'],
    ['a\n\nb', 'a b'],
    ['[a](https://x.test/a)', '[a](https://x.test/b)'],
    ['` x `', 'x'],
    ['|a|b|\n|-|-|\n|1|2|', '|a|b|\n|-|-|\n|2|1|'],
    ['$$\nx^2\n$$', '$$\nx^3\n$$'],
  ])('detects a lossy readback of %j', (a, b) => {
    expect(equivalentMarkdown(a, b)).toBe(false);
    expect(equivalentMarkdown(b, a)).toBe(false);
  });
});

describe('exact serialized limits', () => {
  it.each([
    '🌲'.repeat(125),
    '汉'.repeat(110),
    '"\\'.repeat(80),
    '~~~md\n' + 'x'.repeat(200) + '\n\nend\n~~~',
    '$$\n' + 'y'.repeat(200) + '\n$$',
    toNotionEnhancedMarkdown('> [!tip] 标题\n> Body'),
  ])('never cuts a container or character at the byte limit (%#)', value => {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    expect(markdownBudget(value).bytes).toBe(bytes);
    const doc = 'start\n\n' + value + '\n\nend';
    expect(segmentMarkdown(doc, bytes)).toEqual(['start', value, 'end']);
    expect(segmentMarkdown(doc, bytes - 1)).toBeUndefined();
  });
  it.each([449999, 450000, 450001])('classifies %i JSON bytes', bytes => {
    expect(markdownBudget('x'.repeat(bytes - 2))).toEqual({
      bytes,
      blocks: 1,
      large: bytes > 450000,
    });
  });
  it.each([4499, 4500, 4501])('classifies %i nonblank lines', count => {
    const source = '- item\n'.repeat(count);
    expect(markdownBudget(source)).toMatchObject({
      blocks: count,
      large: count > 4500,
    });
  });
});
