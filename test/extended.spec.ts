import {describe, expect, it} from 'vitest';
import {
  analyzeMarkdown,
  isNotionMarkdownV2Safe,
  toNotionEnhancedMarkdown,
  markdownToBlocks,
  markdownToBlocksWithSync,
  markdownToRichText,
  markdownToSyncDocument,
  syncDocumentToBlocks,
  validateBlocksForAppend,
  type SyntaxOptions,
} from '../src/index.js';

const syntax: SyntaxOptions = {extendedSyntax: true};
const convert = (source: string, options = syntax) => {
  expect(analyzeMarkdown(source, options).requiresBlocks).toBe(false);
  expect(isNotionMarkdownV2Safe(source, options)).toBe(true);
  const markdown = toNotionEnhancedMarkdown(source, options);
  const {blocks, sync} = markdownToBlocksWithSync(source, {sync: options});
  expect(sync.diagnostics.filter(d => d.level === 'error')).toEqual([]);
  expect(syncDocumentToBlocks(markdownToSyncDocument(source, options))).toEqual(
    blocks,
  );
  expect(markdownToBlocks(source, options)).toEqual(blocks);
  validateBlocksForAppend(blocks);
  return {markdown, blocks, sync};
};

describe('opt-in 1.4 syntax', () => {
  it('nests styles across Markdown nodes and uses the same rich text everywhere', () => {
    const source =
      '==**[重点](https://example.org)**== <u><i>字</i></u> <mark>黄</mark> <kbd>Ctrl</kbd>';
    const {markdown, blocks} = convert(source);
    expect(markdown).toContain('<span color="yellow_bg">');
    expect(markdown).toContain('<u>');
    expect(markdown).toContain('`Ctrl`');
    const rich = markdownToRichText(source, syntax);
    expect(blocks).toMatchObject([{paragraph: {rich_text: rich}}]);
    expect(rich).toMatchObject([
      {
        text: {content: '重点', link: {url: 'https://example.org'}},
        annotations: {bold: true, color: 'yellow_background'},
      },
      {text: {content: ' '}},
      {text: {content: '字'}, annotations: {italic: true, underline: true}},
      {text: {content: ' '}},
      {text: {content: '黄'}, annotations: {color: 'yellow_background'}},
      {text: {content: ' '}},
      {text: {content: 'Ctrl'}, annotations: {code: true}},
    ]);
  });
  it.each([
    ['<span style="color: red;">红</span>', 'red', 'red'],
    [
      "<span style='background-color: blue'>蓝</span>",
      'blue_bg',
      'blue_background',
    ],
    ['<span color="orange_bg">橙</span>', 'orange_bg', 'orange_background'],
    [
      '<mark style="background-color:#ff0000">红</mark>',
      'red_bg',
      'red_background',
    ],
  ])('converts %s', (source, xml, color) => {
    const {markdown, blocks} = convert(source);
    expect(markdown).toContain('<span color="' + xml + '">');
    expect(blocks).toMatchObject([
      {paragraph: {rich_text: [{annotations: {color}}]}},
    ]);
  });
  it('handles breaks and styles in headings, lists and table cells', () => {
    const {markdown, blocks} = convert(
      '# <u>Title</u>\n\n- <mark>one</mark><br>two\n\n| h |\n|---|\n| <u>a</u><br />b |',
    );
    expect(markdown).toContain('\\\n  two');
    expect(markdown).toContain('<br />b');
    expect(blocks).toMatchObject([
      {heading_1: {rich_text: [{annotations: {underline: true}}]}},
      {
        bulleted_list_item: {
          rich_text: [
            {annotations: {color: 'yellow_background'}},
            {text: {content: '\n'}},
            {text: {content: 'two'}},
          ],
        },
      },
      {
        table: {
          children: [
            {},
            {
              table_row: {
                cells: [
                  [
                    {annotations: {underline: true}},
                    {text: {content: '\n'}},
                    {text: {content: 'b'}},
                  ],
                ],
              },
            },
          ],
        },
      },
    ]);
  });
  it('separates the title from a lazy first body line, retains children and aliases', () => {
    const source =
      '> [!warning]- **备份** ^backup\n> 正文\n> - 检查\n>\n> > [!hint] <u>提示</u>\n> > 第二行';
    const {markdown, blocks, sync} = convert(source);
    expect(markdown).toContain('<toggle color="yellow_bg">');
    expect(markdown).toContain(
      '<callout icon="💡" color="green_bg">\n<u>提示</u>\n\n第二行\n</callout>',
    );
    expect(markdown).not.toContain('^backup');
    expect(sync.flat.map(n => n.nodeType)).toEqual([
      'toggle',
      'paragraph',
      'list_item',
      'callout',
      'paragraph',
    ]);
    expect(sync.root[0].identity.explicitKey).toBe('backup');
    expect(blocks).toMatchObject([
      {
        toggle: {
          color: 'yellow_background',
          rich_text: [
            {text: {content: '⚠️ '}},
            {text: {content: '备份'}, annotations: {bold: true}},
          ],
          children: [
            {paragraph: {rich_text: [{text: {content: '正文'}}]}},
            {type: 'bulleted_list_item'},
            {
              callout: {
                icon: {emoji: '💡'},
                rich_text: [{annotations: {underline: true}}],
                children: [{type: 'paragraph'}],
              },
            },
          ],
        },
      },
    ]);
  });
  it.each(['+', '-'])('supports a folded alias without a title (%s)', sign => {
    const {markdown, blocks} = convert('> [!faq]' + sign + '\n> answer');
    expect(markdown).toContain('❓ Question\n\nanswer');
    expect(blocks).toMatchObject([{toggle: {children: [{type: 'paragraph'}]}}]);
  });
  it('accepts named custom callouts and overrides', () => {
    const {markdown, blocks} = convert('> [!my-note]\n> body', {
      ...syntax,
      callouts: {
        'my-note': {title: '我的', emoji: '💡', color: 'pink_background'},
      },
    });
    expect(markdown).toBe(
      '<callout icon="💡" color="pink_bg">\n我的\n\nbody\n</callout>',
    );
    expect(blocks).toMatchObject([
      {
        callout: {
          color: 'pink_background',
          icon: {emoji: '💡'},
          rich_text: [{text: {content: '我的'}}],
        },
      },
    ]);
  });
  it('converts nested details and headings, keeping source lines', () => {
    const {markdown, blocks, sync} = convert(
      '<details open>\n<summary>**答案**</summary>\n第一行\n\n<details><summary>#### 子标题</summary>\n- 资料\n</details>\n</details>\n\nEnd',
    );
    expect(markdown).toContain('<toggle>\n');
    expect(markdown).toContain('<toggle heading="h4">\n子标题');
    expect(sync.flat.map(n => n.source?.startLine)).toEqual([1, 3, 5, 6, 10]);
    expect(blocks).toMatchObject([
      {
        toggle: {
          rich_text: [{annotations: {bold: true}}],
          children: [
            {type: 'paragraph'},
            {
              heading_4: {
                is_toggleable: true,
                children: [{type: 'bulleted_list_item'}],
              },
            },
          ],
        },
      },
      {type: 'paragraph'},
    ]);
  });
  it('retains captions and does not put uploaded URLs into identity', () => {
    const url = 'https://example.org/plot.png';
    const {markdown, blocks} = convert('![图一](' + url + ')');
    expect(markdown).toContain('图一');
    expect(blocks).toMatchObject([
      {image: {caption: [{text: {content: '图一'}}]}},
    ]);
    const sync = markdownToSyncDocument('![图一](plot.png)', syntax);
    expect(syncDocumentToBlocks(sync, {assetMap: {'plot.png': url}})).toEqual(
      blocks,
    );
    expect(sync.root[0].identity.plainText).toBe('plot.png');
  });
  it('leaves code and math literal inside and outside nested containers', () => {
    const code =
      '```md\n<details>\n<summary>==x==</summary>\n\n</details>\n```';
    const source =
      code +
      '\n\n> [!tip]\n> `<u>==a==</u>` and $x^2$\n>\n' +
      code
        .split('\n')
        .map(line => '> ' + line)
        .join('\n');
    const {markdown, blocks} = convert(source);
    expect(markdown.split(code)).toHaveLength(3);
    expect(markdown).toContain('`<u>==a==</u>` and $x^2$');
    expect(blocks).toMatchObject([
      {type: 'code'},
      {callout: {children: [{type: 'paragraph'}, {type: 'code'}]}},
    ]);
  });
  it.each([
    '<div>x</div>',
    '<u>missing',
    '<span color="bad">hi</span>',
    '<details>\n<summary>x</summary>\ny',
    '<unknown />',
    '[ref]: https://example.org',
    '[[missing]]',
    '> [!unregistered]\n> hi',
  ])('keeps unsupported input on blocks: %s', source => {
    expect(analyzeMarkdown(source, syntax).requiresBlocks).toBe(true);
  });
});
