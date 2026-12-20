import * as md from '../markdown/index.js';
import * as notion from '../notion/index.js';
import {isSupportedCodeLang} from '../notion/index.js';
import {OBSIDIAN_HIGHLIGHT} from '../markdown/obsidian.js';

export function ensureLength(text: string, copy?: object) {
  const chunks: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + 2000, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks.flatMap((item: string) => notion.richText(item, copy));
}

export function ensureCodeBlockLanguage(lang?: string) {
  if (lang) {
    lang = lang.toLowerCase();
    return isSupportedCodeLang(lang) ? lang : notion.parseCodeLanguage(lang);
  }

  return undefined;
}

export function parseInline(
  element: md.PhrasingContent,
  options?: notion.RichTextOptions,
): notion.RichText[] {
  const copy = {
    annotations: {
      ...(options?.annotations ?? {}),
    },
    url: options?.url,
  };

  switch (element.type) {
    case 'styled':
      Object.assign(copy.annotations, element.style);
      return element.children.flatMap(child => parseInline(child, copy));

    case 'text': {
      if (element.literal) return ensureLength(element.value, copy);
      const output: notion.RichText[] = [];
      let offset = 0;
      for (const match of element.value.matchAll(OBSIDIAN_HIGHLIGHT)) {
        output.push(...ensureLength(element.value.slice(offset, match.index), copy));
        output.push(...ensureLength(match[1], {...copy, annotations: {...copy.annotations, color: 'yellow_background'}}));
        offset = match.index + match[0].length;
      }
      return [...output, ...ensureLength(element.value.slice(offset), copy)];
    }

    case 'delete':
      copy.annotations.strikethrough = true;
      return element.children.flatMap(child => parseInline(child, copy));

    case 'emphasis':
      copy.annotations.italic = true;
      return element.children.flatMap(child => parseInline(child, copy));

    case 'strong':
      copy.annotations.bold = true;
      return element.children.flatMap(child => parseInline(child, copy));

    case 'link':
      copy.url = element.url;
      return element.children.flatMap(child => parseInline(child, copy));

    case 'inlineCode':
      copy.annotations.code = true;
      return ensureLength(element.value, copy);

    case 'inlineMath':
      return [notion.richText(element.value, {...copy, type: 'equation'})];

    case 'break':
      return element.hard ? [notion.richText('\n', copy)] : [];

    default:
      return [];
  }
}
