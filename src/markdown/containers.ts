import {
  GFM_ALERT_MAP,
  isGfmAlertType,
  parseCalloutEmoji,
} from '../notion/common.js';
import type {ApiColor, EmojiRequest} from '../notion/blocks.js';
import type * as md from './types.js';
import {apiColor} from './styles.js';

const aliases = new Map([
  ['abstract', 'ABSTRACT'],
  ['summary', 'ABSTRACT'],
  ['tldr', 'ABSTRACT'],
  ['hint', 'TIP'],
  ['check', 'SUCCESS'],
  ['done', 'SUCCESS'],
  ['help', 'QUESTION'],
  ['faq', 'QUESTION'],
  ['attention', 'WARNING'],
  ['fail', 'FAILURE'],
  ['missing', 'FAILURE'],
  ['error', 'DANGER'],
  ['cite', 'QUOTE'],
]);

function calloutConfig(name: string, options: md.SyntaxOptions) {
  const kind = aliases.get(name) ?? name.toUpperCase();
  const standard = isGfmAlertType(kind)
    ? GFM_ALERT_MAP[kind]
    : kind === 'ABSTRACT'
      ? {title: 'Abstract', emoji: '📋', color: 'blue_background'}
      : undefined;
  const custom = Object.entries(options.callouts ?? {}).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
  if (!standard && !custom) return;
  const emoji = custom?.emoji ?? standard?.emoji ?? '💡';
  const color = custom?.color ?? standard?.color ?? 'default';
  if (parseCalloutEmoji(emoji)?.emoji !== emoji || apiColor(color) !== color)
    throw new Error('Invalid callout icon or color for ' + name);
  return {
    emoji: emoji as EmojiRequest,
    color: color as ApiColor,
    title: custom?.title || standard?.title || name,
  };
}

export function calloutNode(
  quote: md.Blockquote,
  source: string,
  options: md.SyntaxOptions,
): md.Container | undefined {
  const paragraph = quote.children[0];
  if (paragraph?.type !== 'paragraph') return;
  const first = paragraph.children[0];
  if (first?.type !== 'text') return;
  const marker = source.startsWith('[!', first.position?.start.offset)
    ? /^\[!([\w-]+)\]([+-]?)[ \t]*/.exec(first.value)
    : null;
  const icon =
    options.enableEmojiCallouts && !marker
      ? parseCalloutEmoji(first.value)
      : null;
  if (!marker && !icon) return;
  const name = marker?.[1].toLowerCase() ?? '';
  const config = icon ? {...icon, title: 'Note'} : calloutConfig(name, options);
  if (!config && name !== 'toggle') return;
  const prefix = marker?.[0] ?? icon!.emoji;
  const folded = !!marker?.[2];

  // The first unbroken paragraph can contain both a styled title and
  // the start of the body. A body edit must not change the parent's hash.
  const title: md.PhrasingContent[] = [];
  const body: md.PhrasingContent[] = [];
  let inBody = false;
  for (const child of paragraph.children) {
    if (inBody) body.push(child);
    else if (child.type === 'break') inBody = true;
    else if (child.type === 'text') {
      const text =
        child === first
          ? child.value.slice(prefix.length).replace(/^[ \t]+/, '')
          : child.value;
      const at = text.search(/[\r\n]/);
      const label = at < 0 ? text : text.slice(0, at);
      if (label) title.push({...child, value: label});
      if (at < 0) continue;
      inBody = true;
      const value = text.slice(at).replace(/^\r?\n/, '');
      if (value) {
        let position = child.position;
        if (position) {
          const rest = source.slice(position.start.offset, position.end.offset);
          const prefix =
            /^.*?\r?\n(?:[ \t]*>[ \t]?)*[ \t]*/.exec(rest)?.[0] ?? '';
          const offset = (position.start.offset ?? 0) + prefix.length;
          position = {
            ...position,
            start: {
              offset,
              line: position.start.line + 1,
              column: prefix.length - prefix.indexOf('\n'),
            },
          };
        }
        body.push({...child, value, position});
      }
    } else title.push(child);
  }
  // Notion titles are inline only. Keep any title-line images as the
  // first child blocks in the order in which they were written.
  const images = title.filter(child => child.type === 'image');
  const label = title.filter(child => child.type !== 'image');
  if (!label.length)
    label.push({
      type: 'text',
      value: config?.title ?? 'Details',
      literal: true,
    });
  const children = quote.children.slice(1);
  if (body.length)
    children.unshift({
      type: 'paragraph',
      children: body,
      position: body[0].position,
    });
  for (const image of images.reverse())
    children.unshift({
      type: 'paragraph',
      children: [image],
      position: image.position,
    });
  if (folded && config)
    label.unshift({type: 'text', value: config.emoji + ' ', literal: true});
  return {
    type: 'container',
    kind: folded || !config ? 'toggle' : 'callout',
    title: label,
    children,
    emoji: config?.emoji,
    color: config?.color,
    position: quote.position,
  };
}

interface DetailMarker {
  kind: 'open' | 'summary' | 'close' | 'inline';
  summary?: string;
  body?: string;
  tag: string;
}

// CommonMark consumes <details> and following lines as raw HTML. Temporarily
// make each delimiter a thematic break of exactly the same UTF-16 length.
// The source positions of the nested Markdown (and later siblings) survive.
export function detailMarkers(source: string) {
  const markers = new Map<number, DetailMarker>();
  const masked = source.replace(
    /^([ \t]*(?:>[ \t]*)*)(<details(?:[ \t]+open)?>(?:[ \t]*<summary>.*?<\/summary>(?:.*<\/details>)?)?|<summary>.*?<\/summary>|<\/details>)[ \t]*$/gim,
    (line: string, prefix: string, tag: string, offset: number) => {
      const summary = /<summary>(.*?)<\/summary>/i.exec(tag)?.[1];
      const body = /<\/summary>(.*)<\/details>$/i.exec(tag)?.[1];
      const kind = /^<\//.test(tag)
        ? 'close'
        : /^<summary>/i.test(tag)
          ? 'summary'
          : body !== undefined
            ? 'inline'
            : 'open';
      markers.set(offset + prefix.length, {kind, summary, body, tag});
      return (
        prefix + '*'.repeat(tag.length) + line.slice(prefix.length + tag.length)
      );
    },
  );
  return {masked, markers};
}

// A summary (or compact body) is parsed as its own fragment. Relocate
// the positions before resolving highlights, escapes and source IDs.
function fragment(
  parse: (text: string) => md.Root,
  text: string,
  point: NonNullable<md.Root['position']>['start'],
  shift: number,
) {
  const root = parse(text);
  const visit = (node: md.Root | md.MdastContent) => {
    if (node.position) {
      for (const p of [node.position.start, node.position.end]) {
        p.offset = (point.offset ?? 0) + shift + (p.offset ?? 0);
        p.column += point.column - 1 + shift;
        p.line += point.line - 1;
      }
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(root);
  return root.children;
}

export function groupDetails(
  input: md.FlowContent[],
  markers: Map<number, DetailMarker>,
  source: string,
  parse: (text: string) => md.Root,
  unsupported: () => void,
): md.FlowContent[] {
  const result: md.FlowContent[] = [];
  const stack: {
    index: number;
    node: md.ThematicBreak;
    label: md.ThematicBreak;
    summary?: string;
  }[] = [];
  for (const node of input) {
    const marker =
      node.type === 'thematicBreak' &&
      markers.get(node.position?.start.offset ?? -1);
    if (!marker || node.type !== 'thematicBreak') {
      result.push(node);
      continue;
    }
    const top = stack.at(-1);
    if (marker.kind === 'open') {
      stack.push({
        index: result.length,
        node,
        label: node,
        summary: marker.summary,
      });
      result.push(node);
    } else if (
      marker.kind === 'summary' &&
      top &&
      top.summary === undefined &&
      result.length === top.index + 1
    ) {
      top.summary = marker.summary;
      top.label = node;
    } else if (marker.kind === 'inline' || (marker.kind === 'close' && top)) {
      const frame =
        marker.kind === 'inline'
          ? {node, label: node, summary: marker.summary, index: result.length}
          : stack.pop()!;
      const point = frame.label.position!.start;
      const tag = source.slice(point.offset, frame.label.position!.end.offset);
      const children =
        marker.kind === 'inline'
          ? fragment(
              parse,
              marker.body ?? '',
              point,
              tag.toLowerCase().indexOf('</summary>') + 10,
            )
          : result.splice(frame.index).slice(1);
      const summary = frame.summary?.trim() || 'Details';
      const heading = /^(#{1,4})\s+/.exec(summary);
      const text = summary.slice(heading?.[0].length ?? 0);
      const label = frame.summary?.trim()
        ? fragment(
            parse,
            text,
            point,
            tag.indexOf(text, tag.toLowerCase().indexOf('<summary>') + 9),
          )[0]
        : undefined;
      const title: md.PhrasingContent[] =
        label?.type === 'paragraph'
          ? label.children
          : [{type: 'text', literal: true, value: summary}];
      result.push({
        type: 'container',
        kind: 'toggle',
        title,
        children,
        heading: heading?.[1].length as md.Container['heading'],
        position: {start: frame.node.position!.start, end: node.position!.end},
      });
    } else {
      unsupported();
      result.push({
        type: 'html',
        position: node.position,
        value: source.slice(
          node.position?.start.offset,
          node.position?.end.offset,
        ),
      });
    }
  }
  if (stack.length) {
    unsupported();
    const frame = stack[0];
    const position = {
      start: frame.node.position!.start,
      end: input.at(-1)!.position!.end,
    };
    result.splice(frame.index, result.length, {
      type: 'html',
      position,
      value: source.slice(position.start.offset, position.end.offset),
    });
  }
  return result;
}
