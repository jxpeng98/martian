import type * as md from './types.js';
import type {readExtended} from './extended.js';

const bg = (color: string) => color.replace(/_background$/, '_bg');
const tick = String.fromCharCode(96);
function fence(value: string, minimum: number) {
  let length = minimum;
  for (const run of value.matchAll(/`+/g))
    length = Math.max(length, run[0].length + 1);
  return tick.repeat(length);
}

function code(value: string) {
  const delimiter = fence(value, 1);
  const pad = /^`|`$|^ .* $/.test(value) && value.trim() ? ' ' : '';
  return delimiter + pad + value + pad + delimiter;
}

function escape(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/([\\<>\[\]*_~$`])/g, '\\$1')
    .replace(/^([ \t]*)([-+#])(?=\s)/gm, '$1\\$2')
    .replace(/^([ \t]*\d+)([.)])(?=\s)/gm, '$1\\$2');
}

function inline(
  nodes: md.PhrasingContent[],
  table = false,
  stripId = true,
  atStart = true,
): string {
  return nodes
    .map((node, i): string => {
      const last = stripId && i === nodes.length - 1;
      const first = atStart && i === 0;
      switch (node.type) {
        case 'text': {
          const text = last
            ? node.value.replace(
                first ? /(?:^|\s)\^[A-Za-z0-9-]+\s*$/ : /\s\^[A-Za-z0-9-]+\s*$/,
                '',
              )
            : node.value;
          return escape(text);
        }
        case 'styled': {
          const style = node.style;
          const value = inline(node.children, table, last, first);
          if (style.color)
            return '<span color="' + bg(style.color) + '">' + value + '</span>';
          const tag = style.underline
            ? 'u'
            : style.bold
              ? 'b'
              : style.italic
                ? 'i'
                : 's';
          return '<' + tag + '>' + value + '</' + tag + '>';
        }
        case 'strong':
        case 'delete':
        case 'emphasis': {
          const tag =
            node.type === 'strong' ? 'b' : node.type === 'emphasis' ? 'i' : 's';
          return (
            '<' +
            tag +
            '>' +
            inline(node.children, table, last, first) +
            '</' +
            tag +
            '>'
          );
        }
        case 'inlineCode':
          return code(node.value);
        case 'inlineMath':
          return '$' + node.value + '$';
        case 'break':
          return table ? '<br />' : '\\\n';
        case 'image':
        case 'link': {
          const label =
            node.type === 'image'
              ? '![' + escape(node.alt || node.title || '')
              : '[' + inline(node.children, table, last, first);
          const url = node.url.replace(
            /[<>()\s]/g,
            c => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
          );
          return label + '](' + url + ')';
        }
        default:
          throw new Error('Unsupported inline in Markdown v2: ' + node.type);
      }
    })
    .join('');
}

function flow(node: md.FlowContent): string {
  switch (node.type) {
    case 'container': {
      const icon = node.kind === 'callout' ? ' icon="' + node.emoji + '"' : '';
      const color =
        node.color && node.color !== 'default'
          ? ' color="' + bg(node.color) + '"'
          : '';
      const heading = node.heading ? ' heading="h' + node.heading + '"' : '';
      const label = inline(node.title) || '<p />';
      const children = node.children.map(flow);
      return (
        '<' +
        node.kind +
        icon +
        heading +
        color +
        '>\n' +
        [label, ...children].join('\n\n') +
        '\n</' +
        node.kind +
        '>'
      );
    }
    case 'paragraph': {
      const pieces: string[] = [];
      let start = 0;
      for (const [i, child] of node.children.entries()) {
        if (child.type !== 'image') continue;
        if (start < i) pieces.push(inline(node.children.slice(start, i)));
        pieces.push(inline([child]));
        start = i + 1;
      }
      if (start < node.children.length)
        pieces.push(inline(node.children.slice(start)));
      return pieces.join('\n\n');
    }
    case 'heading':
      return '#'.repeat(Math.min(4, node.depth)) + ' ' + inline(node.children);
    case 'thematicBreak':
      return '---';
    case 'math':
      return '$$\n' + node.value + '\n$$';
    case 'code': {
      const delimiter = fence(node.value, 3);
      return (
        delimiter + (node.lang ?? '') + '\n' + node.value + '\n' + delimiter
      );
    }
    case 'blockquote':
      return (
        '<quote>\n<p />\n\n' +
        node.children.map(flow).join('\n\n') +
        '\n</quote>'
      );
    case 'list': {
      const nested = node.children.some(
        item =>
          item.children.length !== 1 || item.children[0]?.type !== 'paragraph',
      );
      if (nested && node.children.every(item => item.checked == null)) {
        const tag = node.ordered ? 'ol' : 'ul';
        const items = node.children.map(item => {
          const first = item.children[0];
          const label =
            first?.type === 'paragraph' &&
            !first.children.some(child => child.type === 'image');
          const content = item.children.map(flow);
          if (!label) content.unshift('<p />');
          return '<li>\n' + content.join('\n\n') + '\n</li>';
        });
        return '<' + tag + '>\n' + items.join('\n') + '\n</' + tag + '>';
      }
      return node.children
        .map((item, i) => {
          const prefix = node.ordered
            ? (node.start ?? 1) + i + '. '
            : item.checked == null
              ? '- '
              : item.checked
                ? '- [x] '
                : '- [ ] ';
          return (
            prefix +
            item.children
              .map((child, j) => {
                const text = flow(child);
                if (!j)
                  return text.replace(/\n/g, '\n' + ' '.repeat(prefix.length));
                return (
                  (child.type === 'list' ? '\n' : '\n\n') +
                  text
                    .split('\n')
                    .map(line => '\t' + line)
                    .join('\n')
                );
              })
              .join('')
          );
        })
        .join('\n');
    }
    case 'table': {
      const rows = node.children.map(
        row =>
          '| ' +
          row.children
            .map(cell =>
              inline(cell.children, true, false).replace(/\|/g, '\\|'),
            )
            .join(' | ') +
          ' |',
      );
      rows.splice(
        1,
        0,
        '| ' + node.children[0].children.map(() => '---').join(' | ') + ' |',
      );
      return rows.join('\n');
    }
    default:
      throw new Error('Unsupported block in Markdown v2: ' + node.type);
  }
}

function extended(node: md.MdastContent): boolean {
  return (
    node.type === 'container' ||
    node.type === 'styled' ||
    node.type === 'break' ||
    node.type === 'image' ||
    (node.type === 'inlineCode' && !!node.fromTag) ||
    (node.type === 'link' && node.url.includes('==')) ||
    (node.type === 'text' &&
      (node.value.includes('==') || node.value.includes('^'))) ||
    ('children' in node && node.children.some(extended))
  );
}

// Protect entire converted roots through the legacy whitespace pass. This
// keeps untouched text (and its saved hash) unchanged and avoids rewriting
// user literals or re-interpreting generated XML as input.
export function renderExtended(
  doc: ReturnType<typeof readExtended>,
  format: (source: string) => string,
): string {
  if (doc.requiresBlocks)
    throw new Error('Source requires the Blocks renderer');
  let marker = '\uE001';
  while (doc.source.includes(marker)) marker += marker;
  const rendered: string[] = [];
  let cursor = 0;
  let source = '';
  for (const node of doc.root.children) {
    if (!extended(node)) continue;
    const start = node.position!.start.offset!;
    source +=
      doc.source.slice(cursor, start) + '# ' + marker + rendered.length + ';';
    rendered.push(flow(node).replace(/\r\n?/g, '\n'));
    cursor = node.position!.end.offset!;
  }
  return format(source + doc.source.slice(cursor)).replace(
    new RegExp('# ' + marker + '(\\d+);', 'g'),
    (_, index) => rendered[Number(index)],
  );
}
