import {expect, it} from 'vitest';
import {
  equivalentMarkdown,
  hasUnknownBlock,
  planMarkdownEdit,
} from '../src/markdown-api.js';

it.each([
  [
    '**Bold** _italic_ ~~del~~ `x`',
    '<b>Bold</b> <i>italic</i> <s>del</s> <code>x</code>',
  ],
  ['- A\n\t- B', '- A\n  - B'],
  [
    '````md\n```\n    -   x\n```\n````',
    '````markdown\n```\n    -   x\n```\n````',
  ],
  ['|甲|乙|\n|---|---|\n|1|2|', '| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |'],
  ['Line\\\nBreak', 'Line<br />Break'],
  ['- item\\\n  next', '- item<br />next'],
  ['<u>one\\\ntwo</u>', '<u>one<br />two</u>'],
  ['|head|\n|---|\n|a<br />b|', '| head |\n| --- |\n| a<br/>b |'],
])('accepts a v2 readback of %s', (source, result) => {
  expect(equivalentMarkdown(source, result)).toBe(true);
});

it.each([
  ['**Bold**', 'Bold'],
  ['[x](https://a.com)', '[x](https://b.com)'],
  ['- A\n\t- B', '- A\n- B'],
  ['```js\nx  \n```', '```js\nx\n```'],
  ['$$\nx + 1\n$$', '$$\nx + 2\n$$'],
  ['# Hello', 'Hello'],
  ['- [x] Done', '- [ ] Done'],
  ['`<br />`', '` `'],
  ['|head|\n|---|\n|a<br />b|', '|head|\n|---|\n|a\\\nb|'],
  ['|head|\n|---|\n|a<br />b|', '|head|\n|---|\n|a|\n|b|'],
  ['[line](https://example.org/a<br/>b)', '[line](https://example.org/a\\\nb)'],
])('rejects lossy conversion of %s', (source, result) => {
  expect(equivalentMarkdown(source, result)).toBe(false);
});

it('plans a whole literal edit even across blank lines', () => {
  const code = '```md\none\n\ntwo\n\nthree\n```';
  const before = 'Intro\n\n' + code + '\n\nEnd';
  expect(planMarkdownEdit(before, before.replace('two', 'new'))).toMatchObject({
    update_content: {
      content_updates: [{old_str: code, new_str: code.replace('two', 'new')}],
    },
  });
  expect(hasUnknownBlock('```md\n<unknown />\n```')).toBe(false);
  expect(hasUnknownBlock('`<unknown />`\n\n<unknown />')).toBe(true);
});
