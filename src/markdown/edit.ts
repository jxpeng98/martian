import {protectLiterals} from './obsidian.js';
import {containerRanges} from './boundaries.js';

function paragraphs(markdown: string): string[] {
  const {text, restore} = protectLiterals(markdown);
  // Container interiors are not independent insertion targets.
  const parts: string[] = [];
  const ranges = containerRanges(text);
  if (!ranges) return [markdown];
  let at = 0,
    i = 0;
  for (const part of text.split('\n\n')) {
    while (ranges[i] && ranges[i][1] <= at) i++;
    if (ranges[i]?.[0] < at) parts[parts.length - 1] += '\n\n' + restore(part);
    else parts.push(restore(part));
    at += part.length + 2;
  }
  return parts;
}

export type MarkdownEdit =
  | {
      type: 'insert_content';
      insert_content: {
        content: string;
        position:
          | {type: 'start' | 'end'}
          | {type: 'before_content'; anchor: string};
      };
    }
  | {
      type: 'update_content';
      update_content: {
        content_updates: Array<{old_str: string; new_str: string}>;
      };
    };

/**
 * Plan independently verifiable searches, never replace_all_matches. Use complete paragraphs
 * so a partial word, emoji or a repeated line cannot target another block.
 * The caller must check the remote baseline before submitting this edit.
 */
export function planMarkdownEdit(
  before: string,
  after: string,
): MarkdownEdit | undefined {
  if (before === after) return undefined;
  if (!before) return insert(after, 'start');
  const suffix = after.slice(before.length + 2);
  if (
    after.startsWith(before + '\n\n') &&
    !before.endsWith('\n') &&
    suffix.trim() &&
    !/^\s/.test(suffix)
  )
    return insert(suffix, 'end');

  const old = paragraphs(before);
  const next = paragraphs(after);
  const batch = disjointEdits(before, after, old, next);
  if (batch) return batch;
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  let tail = 0;
  while (
    tail < Math.min(old.length, next.length) - start &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;

  // Only position against a complete, unique top-level paragraph. Blank
  // lines inside fenced code, equations or containers are not block boundaries.
  if (
    start + tail === old.length &&
    tail &&
    !/(?:```|~~~|\$\$|<|^\s*[>\t])/m.test(before)
  ) {
    const anchor = old[start];
    const content = next.slice(start, next.length - tail).join('\n\n');
    if (
      /^[\p{L}\p{N}][^\n]*$/u.test(anchor) &&
      !/^\s/.test(content) &&
      content.trim() &&
      before.indexOf(anchor) === before.lastIndexOf(anchor)
    ) {
      return {
        type: 'insert_content',
        insert_content: {content, position: {type: 'before_content', anchor}},
      };
    }
  }

  // Anchor an insertion or deletion on a neighbour, including its separator.
  if (start + tail === Math.min(old.length, next.length)) {
    if (start) start--;
    else if (tail) tail--;
  }
  // Bound repeated searches even in a very long run of identical paragraphs.
  for (let attempt = 0; attempt < 4 && (start || tail); attempt++) {
    const target = old.slice(start, old.length - tail).join('\n\n');
    const replacement = next.slice(start, next.length - tail).join('\n\n');
    if (
      target.trim() &&
      replacement.trim() &&
      before.indexOf(target) === before.lastIndexOf(target)
    ) {
      return update(target, replacement);
    }
    start = Math.max(0, start - 1);
    tail = Math.max(0, tail - 1);
  }
  return update(before, after);
}

// Use unchanged unique paragraphs as separators. Bound the number of
// searches, and reject replacements that create another search target.
function disjointEdits(
  before: string,
  after: string,
  old: string[],
  next: string[],
): MarkdownEdit | undefined {
  if (old.length < 3 || next.length < 3) return;
  const indices = new Map<string, number>();
  next.forEach((p, i) => indices.set(p, indices.has(p) ? -1 : i));
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const p of old) {
    if (seen.has(p)) duplicate.add(p);
    seen.add(p);
  }
  let a = 0,
    b = 0;
  const edits: {old_str: string; new_str: string}[] = [];
  for (let i = 0; i <= old.length; i++) {
    const j = i === old.length ? next.length : (indices.get(old[i]) ?? -1);
    if (j < b || (i < old.length && (!old[i].trim() || duplicate.has(old[i]))))
      continue;
    if (i !== a || j !== b) {
      let left = a,
        right = b;
      if (i === a || j === b) {
        if (!a || !b) return;
        left--;
        right--;
      }
      const target = old.slice(left, i).join('\n\n');
      const replacement = next.slice(right, j).join('\n\n');
      if (target !== replacement) {
        if (
          !target.trim() ||
          !replacement.trim() ||
          edits.length >= 50 ||
          before.indexOf(target) !== before.lastIndexOf(target)
        )
          return;
        edits.push({old_str: target, new_str: replacement});
      }
    }
    a = i + 1;
    b = j + 1;
  }
  if (edits.length < 2) return;
  let result = before;
  for (const edit of edits) {
    if (
      edits.some(
        other => other !== edit && other.new_str.includes(edit.old_str),
      )
    )
      return;
    if (result.indexOf(edit.old_str) !== result.lastIndexOf(edit.old_str))
      return;
    result = result.replace(edit.old_str, () => edit.new_str);
  }
  if (result === after)
    return {type: 'update_content', update_content: {content_updates: edits}};
  return undefined;
}

function insert(content: string, type: 'start' | 'end'): MarkdownEdit {
  return {type: 'insert_content', insert_content: {content, position: {type}}};
}

function update(old_str: string, new_str: string): MarkdownEdit {
  return {
    type: 'update_content',
    update_content: {content_updates: [{old_str, new_str}]},
  };
}
