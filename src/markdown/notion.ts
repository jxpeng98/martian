import {
  OBSIDIAN_HIGHLIGHT,
  stripObsidianComments,
  protectLiterals,
} from './obsidian.js';
import {GFM_ALERT_MAP, isGfmAlertType} from '../notion/common.js';
import {normalizeListIndentation} from './indentation.js';
import type {SyntaxOptions} from './types.js';
import {readExtended} from './extended.js';
import {renderExtended} from './v2.js';

export function toNotionEnhancedMarkdown(
  markdown: string,
  formatObsidianMarkup: boolean | SyntaxOptions = true,
): string {
  if (
    typeof formatObsidianMarkup === 'object' &&
    formatObsidianMarkup.extendedSyntax
  ) {
    const parsed = readExtended(markdown, formatObsidianMarkup);
    return renderExtended(parsed, toNotionEnhancedMarkdown);
  }
  const output: string[] = [];
  let previousKind: string | undefined;
  const content = formatObsidianMarkup
    ? stripObsidianComments(markdown)
    : markdown;
  const literals = protectLiterals(content.replace(/\r\n?/g, '\n'));
  for (const line of normalizeListIndentation(literals.text).split('\n')) {
    const kind =
      literals.isBlock(line) ||
      /^\s{0,3}(?:#{1,6}(?:\s|$)|!\[|(?:\*\s*){3,}$|(?:_\s*){3,}$)/.test(line)
        ? 'standalone'
        : /^[ \t]*(?:[-+*]|\d+[.)])[ \t]/.test(line)
          ? 'list'
          : /^\s*>/.test(line)
            ? 'quote'
            : 'text';
    if (
      line.trim() &&
      output[output.length - 1]?.trim() &&
      (kind === 'standalone' ||
        previousKind === 'standalone' ||
        ((kind === 'list' || kind === 'quote') && kind !== previousKind))
    )
      output.push('');
    output.push(
      !line.trim()
        ? line
        : formatObsidianMarkup
          ? formatObsidianLine(line)
          : line.replace(/ {2,}$/, '\\'),
    );
    previousKind = line.trim() ? kind : undefined;
  }
  const formatted = output.join('\n');
  return literals.restore(
    formatObsidianMarkup ? callouts(formatted).text : formatted,
  );
}

function formatObsidianLine(line: string): string {
  const withoutAnchor = line.replace(/(?:^|[ \t]+)\^[A-Za-z0-9_-]+[ \t]*$/, '');
  return withoutAnchor
    .replace(OBSIDIAN_HIGHLIGHT, '<span color="yellow_bg">$1</span>')
    .replace(/ {2,}$/, '\\');
}

export function isNotionMarkdownV2Safe(
  markdown: string,
  options?: SyntaxOptions,
): boolean {
  if (options?.extendedSyntax)
    return !readExtended(markdown, options).requiresBlocks;
  return isSafe(protectLiterals(markdown));
}

function isSafe(literals: ReturnType<typeof protectLiterals>): boolean {
  if (literals.indentedCode) return false;
  for (const text of literals.text.split(/\r?\n/)) {
    if (
      /(?<!\\)(?:<\/?[a-z][\w-]*(?:\s[^>]*|\/?)>|<!--|\[\^[^\]]+\])/i.test(text)
    )
      return false;
    if (/(?<!\\)!\[/.test(text) && !/^\s*!\[[^\]]*\]\([^)]+\)\s*$/.test(text))
      return false;
  }
  return true;
}

// Only lower self-contained, unindented Obsidian callouts with plain
// paragraphs. A folded, nested or lazy continuation needs the block renderer.
function callouts(source: string) {
  const lines = source.split('\n');
  let unsupported = false;
  const marker = /^\s*>+\s*\[![^\]]+\]/;
  for (let i = 0; i < lines.length; i++) {
    if (!marker.test(lines[i])) continue;
    const match = /^> *\[!([a-z]+)\](?:[ \t]+(.*))?$/i.exec(lines[i]);
    const kind = match?.[1].toUpperCase();
    if (!kind || !isGfmAlertType(kind) || (i && lines[i - 1].trim())) {
      unsupported = true;
      break;
    }
    let end = i + 1;
    const body: string[] = [];
    while (end < lines.length && lines[end].startsWith('>')) {
      const line = lines[end++].replace(/^> ?/, '');
      if (/^(?:\s+|>|#|[-*+] |\d+[.)] |\[!|!\[|\||---|~~~)/.test(line))
        unsupported = true;
      body.push(line);
    }
    if (lines[end]?.trim() || unsupported) {
      unsupported = true;
      break;
    }
    const {emoji, color, title} = GFM_ALERT_MAP[kind];
    const heading = match?.[2]?.trim() || title;
    const content = [heading, body.join('\n').trim()]
      .filter(Boolean)
      .join('\n\n');
    lines.splice(
      i,
      end - i,
      '<callout icon="' +
        emoji +
        '" color="' +
        color.replace('_background', '_bg') +
        '">\n' +
        content +
        '\n</callout>',
    );
  }
  return {text: lines.join('\n'), unsupported};
}

/** Classify prepared Markdown. The host resolves wiki targets and local assets first. */
export function analyzeMarkdown(markdown: string, options?: SyntaxOptions) {
  if (options?.extendedSyntax) {
    const {requiresBlocks, needsIdentityCheck} = readExtended(
      markdown,
      options,
    );
    return {requiresBlocks, needsIdentityCheck};
  }
  const literals = protectLiterals(markdown);
  const source = literals.text;
  const requiresBlocks =
    /!?\[\[[^\]]+\]\]/.test(source) ||
    (source.includes('[!') &&
      (callouts(source.replace(/\r\n?/g, '\n')).unsupported ||
        /^(?:[ \t]*>.*)(?:```|~~~|\$\$)/m.test(markdown))) ||
    /<unknown(?:\s|\/?>)/i.test(source) ||
    /^ {0,3}\[[^\]]+\]:/m.test(source) ||
    !isSafe(literals);
  // Anchor extraction depends on rendered inline text, including decoded entities.
  const needsIdentityCheck = /\^|&#(?:0*94|x0*5e);|&Hat;/i.test(source);
  return {requiresBlocks, needsIdentityCheck};
}
