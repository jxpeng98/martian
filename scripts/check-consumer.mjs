// Run from inside the extracted tarball to exercise package exports in Node
// without importing the repository's src, Obsidian, Vitest or a network client.
import assert from 'node:assert/strict';
import {
  markdownToRichText,
  markdownToBlocksWithSync as convert,
} from '@jxpeng98/martian';
import {
  analyzeMarkdown,
  toNotionEnhancedMarkdown,
  planMarkdownEdit,
  segmentMarkdown,
  equivalentMarkdown,
} from '@jxpeng98/martian/markdown';
import {
  markdownToBlocks,
  markdownToSyncDocument,
  syncDocumentToBlocks,
} from '@jxpeng98/martian/blocks';
import {hashContent} from '@jxpeng98/martian/core';
import {
  appendBlocksDeep,
  AppendBlocksDeepError,
} from '@jxpeng98/martian/upload';
import {toNotionEnhancedMarkdownV1} from '@jxpeng98/martian/legacy';

assert.equal(typeof globalThis.window, 'undefined');
assert.equal(markdownToRichText('**独立**')[0].annotations.bold, true);
assert.equal(markdownToBlocks('- item')[0].type, 'bulleted_list_item');
assert.notEqual(hashContent('Draft'), hashContent('Published'));
assert.equal(toNotionEnhancedMarkdownV1('plain'), 'plain');
assert.equal(analyzeMarkdown('Text').requiresBlocks, false);
const syntax = {extendedSyntax: true};
const example =
  '> [!tip]- Hint\n> <u>Answer</u>\n>\n> ![Figure](https://example.org/a.png)';
assert.equal(analyzeMarkdown(example, syntax).requiresBlocks, false);
assert.match(
  toNotionEnhancedMarkdown(example, syntax),
  /<toggle color="green_bg">[\s\S]*<u>Answer<\/u>/,
);
const extended = convert(example, {sync: syntax});
assert.deepEqual(
  extended.sync.flat.map(n => n.nodeType),
  ['toggle', 'paragraph', 'image'],
);
const [, figure] = extended.blocks[0].toggle.children;
assert.equal(figure.image.caption[0].text.content, 'Figure');
assert.equal(
  markdownToRichText('==**x**==', syntax)[0].annotations.color,
  'yellow_background',
);
assert(equivalentMarkdown('**Text**', '<b>Text</b>'));
assert.deepEqual(segmentMarkdown('甲甲\n\n乙乙', 8), ['甲甲', '乙乙']);
assert.equal(
  planMarkdownEdit('a\n\nmid\n\nb', 'A\n\nmid\n\nB').update_content
    .content_updates.length,
  2,
);

const md =
  '# Title\n\n- One\n  - Two\n    - Three\n      - Four\n- Five\n\n| A | B |\n|---|---|\n|甲|乙|\n|丙|丁|\n\nEnd';
const options = {identityVersion: 2};
const {blocks} = convert(md, {sync: options});
assert.deepEqual(
  syncDocumentToBlocks(markdownToSyncDocument(md, options)),
  blocks,
);
const snapshot = JSON.stringify(blocks);
// The first row travels inline with the table, so deferred rows start at 1.
const paths = [
  '0',
  '1',
  '1.0',
  '1.0.0',
  '1.0.0.0',
  '2',
  '3',
  '3.1',
  '3.2',
  '4',
];
for (let stop = 0; stop <= paths.length; stop++) {
  const written = [];
  const client = {
    blocks: {
      children: {
        append: async ({block_id, children, position}) => {
          assert.equal(children.length, 1);
          const path = paths[written.length];
          const parent = path.includes('.')
            ? 'id-' + path.slice(0, path.lastIndexOf('.'))
            : 'page';
          assert.equal(block_id, parent);
          const anchor = written.findLast(row => row.parent === parent);
          if (anchor)
            assert.deepEqual(position, {
              type: 'after_block',
              after_block: {id: anchor.id},
            });
          else assert.equal(position, undefined);
          const id = 'id-' + path;
          written.push({parent, id});
          return {results: [{id, type: children[0].type}]};
        },
      },
    },
  };
  let mappings;
  try {
    const result = await appendBlocksDeep(client, 'page', blocks, {
      batchSize: 1,
      beforeAppend() {
        if (written.length === stop) throw new Error('interrupted');
      },
    });
    assert.equal(stop, paths.length);
    mappings = result.blockMappings;
  } catch (e) {
    if (!(e instanceof AppendBlocksDeepError) || e.message !== 'interrupted')
      throw e;
    assert.equal(e.failedPath.join('.'), paths[stop]);
    mappings = e.partial.blockMappings;
  }
  assert.equal(mappings.length, stop);
  const resumed = await appendBlocksDeep(client, 'page', blocks, {
    batchSize: 1,
    resumeMappings: mappings,
  });
  assert.equal(resumed.requestCount, paths.length - stop);
  assert.deepEqual(
    resumed.blockMappings.map(({path, block}) => [path.join('.'), block.id]),
    paths.map(p => [p, 'id-' + p]),
  );
  assert.equal(written.length, paths.length);
  assert.equal(JSON.stringify(blocks), snapshot);
}
console.log(
  'Packed consumer: root + 5 subpaths, 11 interruption/replay boundaries verified.',
);
