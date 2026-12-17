import {it, expect} from 'vitest';
import {
  analyzeMarkdown,
  toNotionEnhancedMarkdown,
  planMarkdownEdit,
  segmentMarkdown,
  markdownBudget,
} from '../src/index.js';

it('compiles a top-level warning with distinct title and body', () => {
  const md = '> [!warning] 备份\n> 请保存。';
  expect(analyzeMarkdown(md).requiresBlocks).toBe(false);
  expect(toNotionEnhancedMarkdown(md)).toBe(
    '<callout icon="⚠️" color="yellow_bg">\n备份\n\n请保存。\n</callout>',
  );
  expect(toNotionEnhancedMarkdown('> [!note]')).toContain('\nNote\n');
});
it.each([
  '> [!tip]- fold',
  '> [!tip]+ fold',
  '> [!note] test\n> > more',
  '> [!other]',
  '> [!note]\n> ![[a.png]]',
  '> [!note]\n> - list',
  '> [!note]\nnext',
])('keeps complex input on blocks: %s', md => {
  expect(analyzeMarkdown(md).requiresBlocks).toBe(true);
});
it('does not interpret callouts in a fence', () => {
  const md = '```md\n> [!tip] Test\n```';
  expect(toNotionEnhancedMarkdown(md)).toBe(md);
});
it('updates far apart text without resending the middle', () => {
  const before = Array.from({length: 500}, (_, i) => 'P[' + i + ']').join(
    '\n\n',
  );
  const after = before.replace('P[10]', 'ten').replace('P[490]', 'last');
  expect(planMarkdownEdit(before, after)).toEqual({
    type: 'update_content',
    update_content: {
      content_updates: [
        {old_str: 'P[10]', new_str: 'ten'},
        {old_str: 'P[490]', new_str: 'last'},
      ],
    },
  });
});
it('avoids cascading matches', () => {
  expect(
    planMarkdownEdit('one\n\nmiddle\n\ntwo', 'two\n\nmiddle\n\nthree'),
  ).toMatchObject({
    update_content: {content_updates: [{old_str: 'one\n\nmiddle\n\ntwo'}]},
  });
});
it('keeps native callouts together when splitting and editing', () => {
  const first = toNotionEnhancedMarkdown('> [!tip] Update\n> Body');
  const second = first.replace('Body', 'New body');
  const doc = ['x'.repeat(50), first, 'y'.repeat(50)].join('\n\n');
  expect(segmentMarkdown(doc, 95)).toEqual([
    'x'.repeat(50),
    first,
    'y'.repeat(50),
  ]);
  expect(planMarkdownEdit(doc, doc.replace(first, second))).toMatchObject({
    update_content: {content_updates: [{old_str: first, new_str: second}]},
  });
});
it('retains every character when segmenting thousands of small paragraphs', () => {
  const source = Array.from({length: 5200}, (_, i) => String(i)).join('\n\n');
  const parts = segmentMarkdown(source)!;
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.join('\n\n')).toBe(source);
});
it('respects JSON bytes, blocks and container boundaries', () => {
  const code = '```\nhello\n\nworld\n```';
  const md = ['汉'.repeat(6), code, 'a'.repeat(17)].join('\n\n');
  expect(segmentMarkdown(md, 26)).toEqual([
    '汉'.repeat(6),
    code,
    'a'.repeat(17),
  ]);
  expect(segmentMarkdown('汉'.repeat(10), 25)).toBeUndefined();
  expect(markdownBudget('- task\n'.repeat(5200)).large).toBe(true);
  expect(markdownBudget('汉'.repeat(180000)).large).toBe(true);
});
