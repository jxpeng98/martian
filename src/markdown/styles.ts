import type {ApiColor} from '../notion/blocks.js';
import type {PhrasingContent, Styled, Text} from './types.js';

// Map CSS colours to the closest supported hue. Alpha is not representable.
const palette = {
  gray: [128, 128, 128],
  brown: [150, 95, 61],
  orange: [255, 151, 0],
  yellow: [255, 235, 0],
  green: [0, 160, 65],
  blue: [0, 95, 230],
  purple: [140, 50, 200],
  pink: [255, 110, 180],
  red: [240, 35, 35],
};

function hue(value: string): string | undefined {
  if (value === 'grey') return 'gray';
  if (
    Object.prototype.hasOwnProperty.call(palette, value) ||
    value === 'default'
  )
    return value;
  const hex = /^#([a-f\d]{3}|[a-f\d]{6})$/.exec(value)?.[1];
  const rgb = hex
    ? (hex.length === 3 ? hex.replace(/./g, '$&$&') : hex)
        .match(/../g)!
        .map(pair => parseInt(pair, 16))
    : /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/
        .exec(value)
        ?.slice(1)
        .map(Number);
  if (!rgb || rgb.some(channel => channel > 255)) return;
  let best = Infinity;
  let result: string | undefined;
  for (const [name, candidate] of Object.entries(palette)) {
    const distance = candidate.reduce((d, c, i) => d + (c - rgb[i]) ** 2, 0);
    if (distance < best) {
      result = name;
      best = distance;
    }
  }
  return result;
}

export function apiColor(
  value: string,
  background = false,
): ApiColor | undefined {
  const suffix = /_(?:bg|background)$/;
  const name = hue(value.replace(suffix, ''));
  if (!name) return;
  return (name +
    (name !== 'default' && (background || suffix.test(value))
      ? '_background'
      : '')) as ApiColor;
}

type Style = Styled['style'];
const styles = new Map<string, Style>([
  ['u', {underline: true}],
  ['b', {bold: true}],
  ['i', {italic: true}],
  ['s', {strikethrough: true}],
  ['mark', {color: 'yellow_background'}],
]);

function openTag(tag: string, attrs: string): Style | undefined {
  if (!attrs) return styles.get(tag);
  if (tag !== 'mark' && tag !== 'span') return;
  const match = /^(color|style)\s*=\s*(["'])(.*?)\2$/.exec(attrs);
  if (!match) return;
  const css = /^(color|background-color|background)\s*:\s*([^;]+);?$/.exec(
    match[3].trim(),
  );
  if (match[1] === 'style' && !css) return;
  const value = (match[1] === 'style' ? css![2] : match[3]).trim();
  const color = apiColor(
    value,
    tag === 'mark' || !!css?.[1].startsWith('background'),
  );
  return color ? {color} : undefined;
}

// Only consume balanced known delimiters within one inline context. Unknown
// tags remain visible text on the block path and prevent automatic v2 writes.
export function styleInlines(
  input: PhrasingContent[],
  source: string,
  unsupported: () => void,
  allowImage = false,
): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  const stack: {name: string; index: number; style: Style}[] = [];
  function delimiter(node: Text, name: string, style?: Style) {
    const top = stack.at(-1);
    if (style) {
      stack.push({name, index: result.length, style});
      result.push(node);
    } else if (top?.name === name) {
      stack.pop();
      const [start, ...children] = result.splice(top.index);
      result.push({
        type: 'styled',
        style: top.style,
        children,
        position:
          start.position && node.position
            ? {start: start.position.start, end: node.position.end}
            : undefined,
      });
    } else {
      if (name !== '==') unsupported();
      result.push(node);
    }
  }
  for (let index = 0; index < input.length; index++) {
    let node = input[index];
    if (node.type === 'image' && !allowImage) {
      // A link, heading or table cell cannot own an image block.
      unsupported();
      result.push({
        type: 'text',
        literal: true,
        position: node.position,
        value: source.slice(
          node.position?.start.offset,
          node.position?.end.offset,
        ),
      });
      continue;
    }
    if (node.type === 'image' && stack.length) {
      // A style wrapper cannot own a block asset. Keep the delimiters
      // literal rather than letting inline parsing discard the image.
      unsupported();
      stack.length = 0;
    }
    const prior = input[index - 1];
    if (
      node.type === 'text' &&
      prior?.type === 'html' &&
      /^<br\s*\/?>$/i.test(prior.value)
    ) {
      node = {...node, value: node.value.replace(/^\r?\n/, '')};
      if (!node.value) continue;
    }
    if (node.type === 'html') {
      const raw = node.value;
      if (/^<kbd>$/i.test(raw)) {
        const close = input.findIndex(
          (other, i) =>
            i > index &&
            other.type === 'html' &&
            /^<\/kbd>$/i.test(other.value),
        );
        if (close >= 0 && node.position && input[close].position) {
          const end = input[close].position!;
          result.push({
            type: 'inlineCode',
            fromTag: true,
            value: source.slice(node.position.end.offset, end.start.offset),
            position: {start: node.position.start, end: end.end},
          });
          index = close;
          continue;
        }
      }
      if (/^<br\s*\/?>$/i.test(raw)) {
        result.push({type: 'break', hard: true, position: node.position});
        continue;
      }
      const match = /^<(\/?)([a-z]+)(\s[^<>]*)?>$/i.exec(raw);
      const name = match?.[2].toLowerCase() ?? '';
      const attrs = match?.[3]?.trim().toLowerCase() ?? '';
      const text: Text = {...node, type: 'text', literal: true};
      if (match?.[1] && !attrs) delimiter(text, name);
      else {
        const style = openTag(name, attrs);
        if (!style) {
          unsupported();
          result.push(text);
        } else delimiter(text, name, style);
      }
    } else if (node.type === 'text') {
      if (!node.value.includes('==') || node.literal) {
        result.push({...node, literal: true});
        continue;
      }
      const original = source.slice(
        node.position?.start.offset,
        node.position?.end.offset,
      );
      // Escapes and character references are decoded in the AST. Count raw
      // delimiter pairs separately so a literal \== is never activated.
      const markers = original.matchAll(/(?<!=)==(?!=)/g);
      let start = 0;
      for (const match of node.value.matchAll(/(?<!=)==(?!=)/g)) {
        const at = match.index!;
        const raw = markers.next().value;
        if (!raw || original[raw.index! - 1] === '\\') continue;
        const opening = stack.at(-1)?.name !== '==';
        if (opening && /\s/.test(node.value[at + 2] ?? '')) continue;
        if (!opening && /\s/.test(node.value[at - 1] ?? '')) continue;
        if (at > start)
          result.push({
            ...node,
            literal: true,
            value: node.value.slice(start, at),
          });
        delimiter(
          {...node, literal: true, value: '=='},
          '==',
          opening ? {color: 'yellow_background'} : undefined,
        );
        start = at + 2;
      }
      if (start < node.value.length)
        result.push({...node, literal: true, value: node.value.slice(start)});
    } else if (
      node.type === 'link' &&
      node.position &&
      source[node.position.start.offset!] !== '['
    ) {
      // GFM autolinks have a synthetic text label copied from the URL.
      result.push({
        ...node,
        children: node.children.map(child =>
          child.type === 'text' ? {...child, literal: true} : child,
        ),
      });
    } else if ('children' in node) {
      result.push({
        ...node,
        children: styleInlines(node.children, source, unsupported),
      } as PhrasingContent);
    } else result.push(node.type === 'break' ? {...node, hard: true} : node);
  }
  if (stack.some(frame => frame.name !== '==')) unsupported();
  return result;
}
