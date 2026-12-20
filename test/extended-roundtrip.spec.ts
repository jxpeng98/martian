import {expect, it} from 'vitest';
import {
  analyzeMarkdown,
  equivalentMarkdown,
  markdownToBlocksWithSync,
  markdownToRichText,
  toNotionEnhancedMarkdown,
} from '../src/index.js';

const extended = {extendedSyntax: true};
const render = (source: string) => toNotionEnhancedMarkdown(source, extended);
const parse = (source: string) => markdownToBlocksWithSync(source, extended);

it('keeps soft-separated media as individual children of a toggle', () => {
  const body =
    '> [!toggle] **图集 ^gallery**\n> 一览\n> ![甲](https://example.org/a.png)\n> ![乙](https://example.org/b.png)\n> 说明';
  const {sync, blocks} = parse(body);
  expect(sync.root[0].identity.explicitKey).toBe('gallery');
  expect(sync.flat.map(node => node.nodeType)).toEqual([
    'toggle',
    'paragraph',
    'image',
    'image',
    'paragraph',
  ]);
  expect(render(body)).toBe(
    '<toggle>\n<b>图集</b>\n\n一览\n\n![甲](https://example.org/a.png)\n\n![乙](https://example.org/b.png)\n\n说明\n</toggle>',
  );
  expect(blocks[0]).toMatchObject({
    toggle: {
      children: [
        {},
        {image: {caption: [{text: {content: '甲'}}]}},
        {image: {caption: [{text: {content: '乙'}}]}},
        {},
      ],
    },
  });
});

it('keeps URL query markers and normalizes a line break exactly once', () => {
  const url = 'https://example.org/?test==x==';
  expect(render('[test](' + url + ')')).toBe('[test](' + url + ')');
  expect(parse(url).sync.root[0].identity.plainText).toBe(url);
  expect(parse('a<br>\nb').sync.root[0].identity.plainText).toBe('a\nb');
  expect(render('<u>A ^id</u>')).toBe('<u>A</u>');
  expect(render('> [!note] Header\r\n> A\r\n> B')).not.toContain('\r');
});

it('reads back equivalent emphasis without ignoring parent, caption, identity or style changes', () => {
  const md = render(
    '> [!warning]- **Title**\n> <u>Body</u>\n>\n> > [!tip] **Child**\n> > ![图解](https://example.org/x.png)',
  );
  expect(
    equivalentMarkdown(
      md,
      md
        .replace('<b>Title</b>', '**Title**')
        .replace('<b>Child</b>', '**Child**'),
    ),
  ).toBe(true);
  for (const [from, to] of [
    ['<b>Title</b>', 'Title'],
    ['<u>Body</u>', 'Body'],
    ['green_bg', 'red_bg'],
    ['图解', '说明'],
    ['x.png', 'y.png'],
    ['</callout>', ''],
    ['⚠️', '🚫'],
  ]) {
    expect(equivalentMarkdown(md, md.replace(from, to))).toBe(false);
  }
});

it('keeps inline and display literals untouched even after details, comments and emoji', () => {
  const source =
    '😄\n\n<details>\n<summary>==**FAQ**==</summary>\n%%hide%%\n\n```md\n<details>\n<summary>%%example%%</summary>\n</details>\n```\n\n$$\nx^2\n$$\n</details>';
  const md = render(source);
  expect(md).toContain('<span color="yellow_bg"><b>FAQ</b></span>');
  expect(md).toContain('<summary>%%example%%</summary>');
  expect(md).not.toContain('hide');
  expect(parse(source).blocks[1]).toMatchObject({
    toggle: {
      rich_text: [{annotations: {bold: true, color: 'yellow_background'}}],
      children: [{type: 'code'}, {type: 'equation'}],
    },
  });
});

it('preserves literal html inside callouts and rejects malformed input on v2', () => {
  const source = '> [!tip] X\n> \n> <div>html</div>';
  expect(analyzeMarkdown(source, extended).requiresBlocks).toBe(true);
  expect(() => render(source)).toThrow('Blocks');
  expect(parse(source).sync.flat.map(n => n.identity.plainText)).toEqual([
    'X',
    '<div>html</div>',
  ]);
  expect(
    parse('<details>\n<summary>Unclosed</summary>\nBody').sync.root[0].identity
      .plainText,
  ).toBe('<details>\n<summary>Unclosed</summary>\nBody');
});

it('preserves escaped delimiters, adjacent non-IDs and keyboard labels verbatim', () => {
  const s = '\\==escaped== ==ok==^value <kbd>**Ctrl**</kbd>';
  expect(render(s)).toBe(
    '==escaped== <span color="yellow_bg">ok</span>^value `**Ctrl**`',
  );
  expect(parse(s).sync.root[0].identity.plainText).toBe(
    '==escaped== ok^value **Ctrl**',
  );
  expect(render('==foo==^bar')).toContain('^bar');
  expect(markdownToRichText('<kbd>**Ctrl**</kbd>', extended)).toMatchObject([
    {text: {content: '**Ctrl**'}, annotations: {code: true, bold: false}},
  ]);
});

it.each([
  '[[a|b]]',
  '[[_TOC_]]',
  '![x](local.png)',
  'note[^a]\n\n[^a]: **note**',
  '<span color="red" onclick="alert(1)">text</span>',
])('does not bypass safety checks for %s', source => {
  expect(analyzeMarkdown(source, extended).requiresBlocks).toBe(true);
});

it('retains source positions with compact summaries after non-ASCII text', () => {
  const source = 'Header\n\n<details><summary>==主题==</summary>答案</details>';
  const {sync} = parse(source);
  expect(sync.flat.map(n => n.identity.plainText)).toEqual([
    'Header',
    '主题',
    '答案',
  ]);
  expect(sync.flat[2].source).toMatchObject({
    startLine: 3,
    startColumn: source.split('\n')[2].indexOf('答案') + 1,
  });
  expect(render(source)).toContain('<span color="yellow_bg">主题</span>');
});

it('keeps captions across an explicitly supplied URL and does not leak titles to anchors', () => {
  const source = '![](https://example.org/img.png "Figure ^one")';
  expect(render(source)).toBe('![Figure ^one](https://example.org/img.png)');
  const doc = parse(source);
  expect(doc.sync.root[0].identity.explicitKey).toBeUndefined();
  expect(doc.blocks).toMatchObject([
    {image: {caption: [{text: {content: 'Figure ^one'}}]}},
  ]);
});

it('refuses an invalid configuration before inserting attribute values', () => {
  const syntax = {...extended, callouts: {foo: {emoji: 'x">' as never}}};
  expect(() => toNotionEnhancedMarkdown('> [!foo] hi', syntax)).toThrow(
    'Invalid callout',
  );
  expect(() => markdownToBlocksWithSync('> [!foo] hi', syntax)).toThrow(
    'Invalid callout',
  );
});

it('preserves title images, unsupported linked images and escaped callouts', () => {
  const src = '> [!note] ![Photo](https://example.org/photo.png)';
  expect(render(src)).toContain(
    'Note\n\n![Photo](https://example.org/photo.png)',
  );
  expect(parse(src).blocks).toMatchObject([
    {callout: {children: [{image: {caption: [{text: {content: 'Photo'}}]}}]}},
  ]);
  const img = '![Photo](https://example.org/photo.png)';
  expect(
    parse('[' + img + '](https://example.org/)').sync.root[0].identity
      .plainText,
  ).toBe(img);
  expect(parse('> \\[!warning] literal').blocks[0].type).toBe('quote');
});

it('honours emoji callouts on both paths when enabled', () => {
  const syntax = {extendedSyntax: true, enableEmojiCallouts: true};
  const note = '> 💡 **Plan**\n> Text';
  expect(toNotionEnhancedMarkdown(note, syntax)).toBe(
    '<callout icon="💡" color="green_bg">\n<b>Plan</b>\n\nText\n</callout>',
  );
  expect(markdownToBlocksWithSync(note, syntax).blocks).toMatchObject([
    {
      callout: {
        rich_text: [{text: {content: 'Plan'}, annotations: {bold: true}}],
        children: [{type: 'paragraph'}],
      },
    },
  ]);
  expect(parse(note).blocks[0].type).toBe('quote');
});

it('protects literal comments inside summary and compact body fragments', () => {
  const src = '<details><summary>`%%a%%`</summary>%%hide%%`%%b%%`</details>';
  expect(render(src)).toBe('<toggle>\n`%%a%%`\n\n`%%b%%`\n</toggle>');
  expect(parse(src).sync.flat.map(n => n.identity.plainText)).toEqual([
    '%%a%%',
    '%%b%%',
  ]);
});
