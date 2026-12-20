import {expect, it} from 'vitest';
import {equivalentMarkdown} from '../src/index.js';

const local =
  '<span color="yellow_bg"><b>[重点](https://example.org)</b></span> 和 <u><i>字</i></u>、`Ctrl`';
const remote =
  '[<b><span color="yellow_bg">重点</span></b>](https://example.org) 和 <i><u>字</u></i>、<code>Ctrl</code>';
it('accepts v2 reordered annotations on a link and nested text', () => {
  expect(equivalentMarkdown(local, remote)).toBe(true);
  expect(
    equivalentMarkdown(
      '<toggle>\nTitle\n\n' + local + '\n</toggle>',
      '<toggle>\nTitle\n\n' + remote + '\n</toggle>',
    ),
  ).toBe(true);
});
it.each([
  ['yellow_bg', 'red_bg'],
  ['https://example.org', 'https://example.net'],
  ['<u>字</u>', '字'],
  ['重点</span>', '重</span>点'],
  ['</span></b>', '</b></span>'],
  ['<code>Ctrl</code>', 'Ctrl'],
  ['字', '另'],
])('rejects changed or malformed v2 formatting %s', (a, b) => {
  expect(equivalentMarkdown(local, remote.replace(a, b))).toBe(false);
});
it('keeps conflicting colours and literal HTML order significant', () => {
  const a = '<span color="red"><span color="blue">x</span></span>';
  expect(
    equivalentMarkdown(
      a,
      a.replace('red', 'blue').replace('blue">x', 'red">x'),
    ),
  ).toBe(false);
  expect(equivalentMarkdown('`<i><u>x</u></i>`', '`<u><i>x</i></u>`')).toBe(
    false,
  );
});
