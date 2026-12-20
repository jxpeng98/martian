import {MarkdownReader} from './obsidian.js';
import {containerRanges} from './boundaries.js';

const bytes = (source: string) =>
  new TextEncoder().encode(JSON.stringify(source)).length;

// Leave room for JSON keys, position and API version. Count candidate
// block lines conservatively, including list items without blank separators.
export function markdownBudget(source: string) {
  const size = bytes(source);
  const blocks = source.split('\n').filter(line => line.trim()).length;
  return {bytes: size, blocks, large: size > 450000 || blocks > 4500};
}

// Split only at top-level AST boundaries. Return undefined when a single
// indivisible container needs the block engine instead.
export function segmentMarkdown(
  source: string,
  maxBytes = 450000,
  maxBlocks = 4500,
): string[] | undefined {
  if (maxBytes < 2 || maxBlocks < 1) return undefined;
  const parts: string[] = [];
  let start = 0,
    size = 2,
    lines = 0;
  const reader = new MarkdownReader();
  const ranges = containerRanges(source, reader.literalRanges(source));
  if (!ranges) return undefined;
  const root = reader.takeRoot(source);
  let range = 0;
  const nodes = (root.children ?? []).filter(node => {
    const at = node.position?.start.offset ?? 0;
    while (ranges[range] && ranges[range][1] <= at) range++;
    return !ranges[range] || ranges[range][0] >= at;
  });
  for (let i = 0; i < nodes.length; i++) {
    const at = nodes[i].position?.start.offset ?? 0;
    const end = nodes[i + 1]?.position?.start.offset ?? source.length;
    const boundary =
      end < source.length && source.slice(end - 2, end) === '\n\n';
    const value = source.slice(i === 0 ? 0 : at, boundary ? end - 2 : end);
    const cost = bytes(value) - 2;
    const count = value.split('\n').length;
    if (size + cost > maxBytes || lines + count > maxBlocks) {
      if (at <= start + 2 || source.slice(at - 2, at) !== '\n\n')
        return undefined;
      parts.push(source.slice(start, at - 2));
      start = at;
      size = 2;
      lines = 0;
    }
    size += cost + (boundary ? 4 : 0);
    lines += count + (boundary ? 1 : 0);
  }
  parts.push(source.slice(start));
  if (
    parts.some(
      p =>
        !p.trim() ||
        bytes(p) > maxBytes ||
        p.split('\n').filter(line => line.trim()).length > maxBlocks,
    )
  )
    return undefined;
  return parts;
}
