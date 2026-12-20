import {unified} from 'unified';
import markdown from 'remark-parse';
import gfm from 'remark-gfm';
import remarkMath from 'remark-math';

interface PositionedNode {
  type: string;
  value?: string;
  position?: {start: {offset?: number}; end: {offset?: number}};
  children?: PositionedNode[];
  title?: unknown;
}

const literalNodes = new Set(['code', 'inlineCode', 'math', 'inlineMath']);
const parser = unified().use(markdown).use(gfm).use(remarkMath);

/** Source intervals that must not be scanned for links or attachments. */
export function markdownLiteralRanges(body: string): Array<[number, number]> {
  return collectRanges(parser.parse(body));
}

function collectRanges(root: PositionedNode, types?: string[]): Array<[number, number]> {
  const literals: Array<[number, number]> = [];
  const visit = (node: PositionedNode) => {
    if (literalNodes.has(node.type)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        literals.push([start, end]);
        types?.push(node.type);
      }
    } else node.children?.forEach(visit);
  };
  visit(root);

  return literals;
}

/** Mask literals before *any* line-based v2 rewrites, including list indentation. */
export function protectLiterals(source: string) {
  const values: string[] = [];
  let marker = '\uE000';
  while (source.includes(marker)) marker += marker;
  const types: string[] = [];
  const ranges = /[`$\t]|~~~| {4}/.test(source)
    ? collectRanges(parser.parse(source), types) : [];
  let cursor = 0;
  let text = '';
  let indentedCode = false;
  for (const [i, [start, end]] of ranges.entries()) {
    const value = source.slice(start, end);
    const block = types[i] === 'code' || types[i] === 'math';
    if (types[i] === 'code' && !/^[ ]{0,3}(?:```|~~~)/.test(value)) indentedCode = true;
    values.push(value);
    text += source.slice(cursor, start) + marker + (block ? 'B' : 'I') + i + ';';
    cursor = end;
  }
  text += source.slice(cursor);
  return {
    text,
    indentedCode,
    isBlock: (line: string) => line.trimStart().startsWith(marker + 'B'),
    restore: (output: string) => output.replace(
      new RegExp(marker + '[BI](\\d+);', 'g'), (_, index) => values[Number(index)]),
  };
}

/** Scope this reader to one conversion. Only unchanged text can reuse offsets.
 * Hand the tree off once because the block renderer may rewrite its nodes. */
export class MarkdownReader {
  private cached?: {
    source: string;
    root: PositionedNode;
    ranges: Array<[number, number]>;
  };

  literalRanges = (source: string): Array<[number, number]> => {
    if (source !== this.cached?.source) {
      const root = parser.parse(source);
      this.cached = {source, root, ranges: collectRanges(root)};
    }
    return this.cached.ranges;
  };

  takeRoot(source: string): PositionedNode {
    const entry = this.cached;
    this.cached = undefined;
    return entry?.source === source ? entry.root : parser.parse(source);
  }
}

/** Keep otherwise unsupported source as readable text on the block sync path. */
export function preserveSourceText(root: PositionedNode, source: string): void {
  const visit = (parent: PositionedNode) => {
    if (parent.type === 'container' && Array.isArray(parent.title))
      visit({type: 'paragraph', children: parent.title});
    parent.children?.forEach((child, index, siblings) => {
      const inline = child.type === 'footnoteReference' ||
        child.type === 'linkReference' || child.type === 'imageReference';
      const flow = child.type === 'footnoteDefinition' || child.type === 'definition' ||
        (child.type === 'html' && ['root', 'blockquote', 'listItem', 'container'].includes(parent.type));
      if (!inline && !flow) {
        visit(child);
        return;
      }
      const position = child.position;
      const start = position?.start.offset;
      const end = position?.end.offset;
      if (start === undefined || end === undefined)
        throw new Error('Missing source position for ' + child.type);
      const text = {type: 'text', value: source.slice(start, end), position};
      siblings[index] = flow ? {type: 'paragraph', children: [text], position} : text;
    });
  };
  visit(root);
}

/** Remove Obsidian comments without introducing Markdown indentation; preserve source line numbers. */
export function stripObsidianComments(body: string, ranges?: Array<[number, number]>): string {
  if (!body.includes('%%')) return body;
  const literals = ranges ?? markdownLiteralRanges(body);
  let offset = 0;
  let nextLiteral = 0;
  let result = '';
  while (true) {
    const start = body.indexOf('%%', offset);
    if (start < 0) return result + body.slice(offset);
    while (nextLiteral < literals.length && literals[nextLiteral][1] <= start)
      nextLiteral++;
    const literal = literals[nextLiteral];
    if ((literal && literal[0] <= start) || body[start - 1] === '\\') {
      const end = literal && literal[0] <= start ? literal[1] : start + 2;
      result += body.slice(offset, end);
      offset = end;
      continue;
    }
    const end = body.indexOf('%%', start + 2);
    if (end < 0) return result + body.slice(offset);
    result += body.slice(offset, start) + body.slice(start, end + 2).replace(/[^\r\n]/g, '');
    offset = end + 2;
  }
}

export const OBSIDIAN_HIGHLIGHT = /(?<![\\=])==([^=\n]+)==(?!=)/g;
