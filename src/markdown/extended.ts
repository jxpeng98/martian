import type * as md from './types.js';
import {
  MarkdownReader,
  stripObsidianComments,
  preserveSourceText,
} from './obsidian.js';
import {styleInlines} from './styles.js';
import {calloutNode, detailMarkers, groupDetails} from './containers.js';

// Remark includes a standalone image in a neighbouring paragraph if the
// author omitted blank lines. Consume only the separating line endings.
function imageLines(children: md.PhrasingContent[], unsupported: () => void) {
  const parts = [...children];
  for (const [i, node] of children.entries()) {
    if (node.type !== 'image') continue;
    for (const offset of [-1, 1]) {
      const neighbour = children[i + offset];
      if (!neighbour || neighbour.type === 'break') continue;
      const separator = offset === -1 ? /\r?\n[ \t]*$/ : /^[ \t]*\r?\n/;
      if (neighbour.type !== 'text' || !separator.test(neighbour.value)) {
        unsupported();
        continue;
      }
      const current = parts[i + offset] as md.Text;
      parts[i + offset] = {
        ...current,
        value: current.value.replace(separator, ''),
      };
    }
  }
  return parts.filter((node, i) => {
    if (node.type === 'break')
      return parts[i - 1]?.type !== 'image' && parts[i + 1]?.type !== 'image';
    return node.type !== 'text' || node.value.length > 0;
  });
}

function maskDetails(source: string, reader: MarkdownReader) {
  const {masked, markers} = detailMarkers(source);
  if (!markers.size) return {masked, markers};
  // A delimiter-looking line inside a fence or an equation is content.
  const positions = [...markers.keys()];
  let i = 0,
    cursor = 0,
    restored = '';
  for (const [start, end] of reader.literalRanges(masked)) {
    while (positions[i] < start) i++;
    if (positions[i] >= end || i === positions.length) continue;
    restored += masked.slice(cursor, start) + source.slice(start, end);
    cursor = end;
    while (positions[i] < end) markers.delete(positions[i++]);
  }
  return {masked: restored + masked.slice(cursor), markers};
}

/** Both renderers consume this tree. Source positions stay in the comment-stripped note. */
export function readExtended(
  input: string,
  options: md.SyntaxOptions,
  reader = new MarkdownReader(),
) {
  let source = input;
  let details = maskDetails(source, reader);
  if (source.includes('%%')) {
    const ranges = [...reader.literalRanges(details.masked)];
    // The masked line may itself contain code or math in a summary or
    // compact body. Check those fragments before removing comments.
    for (const [offset, {tag, summary, body}] of details.markers) {
      if (!tag.includes('%%')) continue;
      const start = tag.toLowerCase().indexOf('<summary>') + '<summary>'.length;
      for (const [value, at] of [
        [summary, start],
        [body, start + (summary?.length ?? 0) + '</summary>'.length],
      ] as const) {
        if (!value?.includes('%%')) continue;
        for (const [a, b] of reader.literalRanges(value))
          ranges.push([offset + at + a, offset + at + b]);
      }
    }
    source = stripObsidianComments(
      source,
      ranges.sort(([a], [b]) => a - b),
    );
    if (source !== input) details = maskDetails(source, reader);
  }
  const parse = (s: string) => reader.takeRoot(s) as unknown as md.Root;
  const root = parse(details.masked);
  let requiresBlocks = false;
  let needsIdentityCheck = false;
  const unsupported = () => {
    requiresBlocks = true;
  };

  function inline(children: md.PhrasingContent[], allowImage = false) {
    // Wiki targets can contain emphasis nodes, e.g. [[_TOC_]].
    const start = children[0]?.position?.start.offset;
    const end = children.at(-1)?.position?.end.offset;
    if (
      start !== undefined &&
      end !== undefined &&
      source.slice(start, end).includes('[[')
    ) {
      const outside = children
        .map(node => (node.type === 'text' ? node.value : ' '))
        .join('');
      if (/\[\[[^\]]+\]\]/.test(outside)) unsupported();
    }
    const check = (child: md.PhrasingContent) => {
      switch (child.type) {
        case 'text':
          if (/!?\[\[[^\]]+\]\]|\[\^[^\]]+\]/.test(child.value)) unsupported();
          if (child.value.includes('^')) needsIdentityCheck = true;
          return;
        case 'image':
          if (!/^https?:\/\//i.test(child.url)) unsupported();
          return;
        case 'strong':
        case 'emphasis':
        case 'delete':
        case 'link':
          child.children.forEach(check);
          return;
        case 'inlineCode':
        case 'inlineMath':
        case 'html':
        case 'break':
          return;
        default:
          unsupported();
      }
    };
    children.forEach(check);
    const content =
      allowImage && children.some(child => child.type === 'image')
        ? imageLines(children, unsupported)
        : children;
    return styleInlines(content, source, unsupported, allowImage);
  }

  function flows(nodes: md.FlowContent[]): md.FlowContent[] {
    const grouped = details.markers.size
      ? groupDetails(nodes, details.markers, source, parse, unsupported)
      : nodes;
    return grouped.map(child => {
      let node = child;
      if (node.type === 'blockquote') {
        const callout = calloutNode(node, source, options);
        if (callout) node = callout;
        else if (node.children[0]?.type === 'paragraph') {
          const first = node.children[0].children[0];
          if (first?.type === 'text' && /^\[![^\]]+\]/.test(first.value))
            unsupported();
        }
      }
      switch (node.type) {
        case 'paragraph':
        case 'heading':
          node.children = inline(node.children, node.type === 'paragraph');
          break;
        case 'container':
          node.title = inline(node.title);
          node.children = flows(node.children);
          break;
        case 'blockquote':
          node.children = flows(node.children);
          break;
        case 'list':
          for (const item of node.children)
            item.children = flows(item.children);
          break;
        case 'table':
          for (const row of node.children)
            for (const cell of row.children)
              cell.children = inline(cell.children);
          break;
        case 'code':
          if (
            !/^(?:~~~|```)/.test(
              source.slice(
                node.position?.start.offset,
                node.position?.end.offset,
              ),
            )
          )
            unsupported();
          break;
        case 'math':
        case 'thematicBreak':
          break;
        default:
          unsupported();
      }
      return node;
    });
  }
  root.children = flows(root.children);
  if (requiresBlocks) preserveSourceText(root, source);
  return {root, source, requiresBlocks, needsIdentityCheck};
}
