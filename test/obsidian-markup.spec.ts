import {describe, expect, it} from 'vitest';
import {markdownToBlocksWithSync, markdownToRichText, stripObsidianComments} from '../src/index.js';

describe('Obsidian markup', () => {
  it('removes comments without shifting fenced code, equation or inline literal ranges', () => {
    const source = '%% private\nstill private %%\n\n```ts\n%% inside code %%\n```\n\n$$\na %% b %% c\n$$\n\n`%%inline%%` and $a %% b %% c$';
    const cleaned = stripObsidianComments(source);
    expect(cleaned.split('\n').length).toBe(source.split('\n').length);
    expect(cleaned.split('\n').slice(3)).toEqual(source.split('\n').slice(3));
    const {sync} = markdownToBlocksWithSync(source, {
      sync: {identityVersion: 2, includeSourceRange: true, keyStrategy: 'semantic-with-position'},
    });
    expect(sync.root.map(node => node.source?.startLine)).toEqual([4, 8, 12]);
    expect(sync.root[0].syncKey).toContain('@L4C1');
    expect(JSON.stringify(sync)).not.toContain('private');
  });

  it('maps visible highlights to background annotations and keeps inline code literal', () => {
    const [start, highlighted, gap, code] = markdownToRichText('before ==重点== `==literal==`');
    expect(start).toMatchObject({text: {content: 'before '}});
    expect(highlighted).toMatchObject({text: {content: '重点'}, annotations: {color: 'yellow_background'}});
    expect(gap).toMatchObject({text: {content: ' '}});
    expect(code).toMatchObject({text: {content: '==literal=='}, annotations: {code: true}});
  });
});

it.each([['Visible', 'paragraph'], ['- item', 'bulleted_list_item'], ['# Title', 'heading_1']])(
  'keeps the block type after a leading comment before %s', (visible, type) => {
    expect(markdownToBlocksWithSync('%% private %%' + visible).blocks.map(block => block.type)).toEqual([type]);
  },
);

it('retains raw HTML, footnote references and definitions in block sync', () => {
  const body = 'Title[^n]\n\n[^n]: retained note\n\n<div>retained HTML</div>';
  const result = markdownToBlocksWithSync(body, {sync: {identityVersion: 2}});
  expect(result.sync.root.map(node => node.identity.plainText)).toEqual([
    'Title[^n]', '[^n]: retained note', '<div>retained HTML</div>',
  ]);
});
