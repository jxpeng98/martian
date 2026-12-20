import {MarkdownReader, protectLiterals} from './obsidian.js';
import {containerLine} from './boundaries.js';

// Compare the editable syntax tree, never just its plain text. Only normalize
// equivalent spellings we know the v2 serializer emits.
const tags: Record<string, string> = {strong: 'b', emphasis: 'i', delete: 's'};
const languages: Record<string, string> = {
  md: 'markdown',
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  'plain text': '',
};

function signature(markdown: string): string {
  const literals = protectLiterals(markdown);
  const text = literals.text.replace(
    /<code>([^<\n]*)<\/code>/g,
    (_, value: string) => {
      const text = value
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      const fence = '`'.repeat(
        1 + Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length)),
      );
      return fence + ' ' + text + ' ' + fence;
    },
  );
  // Otherwise CommonMark groups a tag with the title as a single HTML
  // node. Keep each actual tag, including all attributes and its order,
  // distinct from the editable Markdown on either side.
  const parts: unknown[] = [];
  let cursor = 0;
  for (const tag of text.matchAll(containerLine)) {
    const part = text.slice(cursor, tag.index);
    parts.push(
      tree(literals.restore(part)),
      tag[0],
      part.endsWith('\n\n'),
      text.startsWith('\n\n', tag.index! + tag[0].length),
    );
    cursor = tag.index! + tag[0].length;
  }
  parts.push(tree(literals.restore(text.slice(cursor))));
  return JSON.stringify(parts);
}

function tree(source: string) {
  const root = new MarkdownReader().takeRoot(source);
  const tokens: unknown[] = [];
  // Notion moves annotations inside links and orders them independently
  // of their source nesting. Compare their scope on each leaf instead.
  let valid = true;
  function visit(node: typeof root, marks: string[]) {
    const {type, children, position, ...data} = node;
    const tag = Object.prototype.hasOwnProperty.call(tags, type)
      ? tags[type]
      : undefined;
    if (!tag) {
      const fields: Record<string, unknown> = {...data};
      delete fields.spread;
      if (type === 'code') {
        const lang = String(fields.lang ?? '').toLowerCase();
        fields.lang = Object.prototype.hasOwnProperty.call(languages, lang)
          ? languages[lang]
          : lang;
      }
      // A cell break must stay inside its row. Replacing the tag with a
      // newline before parsing can turn one GFM row into two.
      if (type === 'html' && /^<br\s*\/>$/.test(node.value ?? ''))
        tokens.push(['break', {}, marks.slice().sort()]);
      else
        tokens.push([
          type,
          fields,
          children?.length ? [] : marks.slice().sort(),
        ]);
    }
    if (children) {
      const active = tag ? [...marks, tag] : [...marks];
      const stack: {name: string; start: number}[] = [];
      for (const child of children) {
        const html = child.type === 'html' ? (child.value ?? '') : '';
        const open = /^<([bisu]|span color="[a-z_]+")>$/.exec(html);
        const close = /^<\/(span|[bisu])>$/.exec(html);
        if (open) {
          const name = open[1].split(' ')[0];
          // Conflicting colours are order-dependent.
          if (name === 'span' && active.some(m => m.startsWith('span ')))
            valid = false;
          stack.push({name, start: tokens.length});
          active.push(open[1]);
        } else if (close) {
          const frame = stack.pop();
          if (
            !frame ||
            frame.name !== close[1] ||
            frame.start === tokens.length
          )
            valid = false;
          active.pop();
        } else visit(child, active);
      }
      if (stack.length) valid = false;
      if (!tag) tokens.push('/' + type);
    }
  }
  visit(root, []);
  return valid ? tokens : ['unverified', source];
}

export function hasUnknownBlock(source: string): boolean {
  const unknown = /<unknown(?:\s|\/?>)/i;
  return unknown.test(source) && unknown.test(protectLiterals(source).text);
}

export function equivalentMarkdown(expected: string, actual: string): boolean {
  if (expected === actual) return true;
  return signature(expected) === signature(actual);
}
