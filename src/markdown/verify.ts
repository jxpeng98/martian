import {MarkdownReader, protectLiterals} from './obsidian.js';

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
  const source = literals.restore(
    literals.text
      .replace(/<br\s*\/>/g, '\\\n')
      .replace(/<code>([^<\n]*)<\/code>/g, (_, value: string) => {
        const text = value
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&');
        const fence = '`'.repeat(
          1 +
            Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length)),
        );
        return fence + ' ' + text + ' ' + fence;
      }),
  );
  const root = new MarkdownReader().takeRoot(source);
  const tokens: unknown[] = [];
  function visit(node: typeof root) {
    const {type, children, position, ...data} = node;
    const tag = Object.prototype.hasOwnProperty.call(tags, type)
      ? tags[type]
      : undefined;
    if (tag) tokens.push('<' + tag + '>');
    else if (type === 'html' && /^<\/?[bis]>$/.test(node.value ?? ''))
      tokens.push(node.value);
    else {
      const fields: Record<string, unknown> = {...data};
      delete fields.spread;
      if (type === 'code') {
        const lang = String(fields.lang ?? '').toLowerCase();
        fields.lang = Object.prototype.hasOwnProperty.call(languages, lang)
          ? languages[lang]
          : lang;
      }
      tokens.push([type, fields]);
    }
    if (children) {
      children.forEach(visit);
      tokens.push(tag ? '</' + tag + '>' : '/' + type);
    }
  }
  visit(root);
  return JSON.stringify(tokens);
}

export function hasUnknownBlock(source: string): boolean {
  const unknown = /<unknown(?:\s|\/?>)/i;
  return unknown.test(source) && unknown.test(protectLiterals(source).text);
}

export function equivalentMarkdown(expected: string, actual: string): boolean {
  if (expected === actual) return true;
  return signature(expected) === signature(actual);
}
