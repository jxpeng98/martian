import {unified} from 'unified';
import markdown from 'remark-parse';
import type * as notion from './notion/index.js';
import {
  BlocksOptions,
  parseBlocks,
  parseRichText,
  RichTextOptions,
} from './parser/internal.js';
import type * as md from './markdown/index.js';
import {readExtended} from './markdown/extended.js';
import gfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {
  MarkdownReader,
  preserveSourceText,
  stripObsidianComments,
} from './markdown/obsidian.js';
import {
  buildSyncDocument,
  syncDocumentToBlocks as renderSyncDocumentToBlocks,
  type SyncDocument,
  type SyncOptions,
  type SyncRenderOptions,
} from './sync/index.js';

/**
 * Parses Markdown content into Notion Blocks.
 *
 * @param body Any Markdown or GFM content
 * @param options Any additional option
 */
export function markdownToBlocks(
  body: string,

  options?: BlocksOptions,
): notion.Block[] {
  if (options?.extendedSyntax)
    return renderSyncDocumentToBlocks(
      markdownToSyncDocument(body, options),
      options,
    );
  const root = unified()
    .use(markdown)
    .use(gfm)
    .use(remarkMath)
    .parse(stripObsidianComments(body));
  return parseBlocks(root as unknown as md.Root, options);
}

/**
 * Parses inline Markdown content into Notion RichText objects.
 * Use extendedSyntax to enable inline style tags and combined highlights.
 *
 * @param text any inline Markdown or GFM content
 * @param options Any additional option
 */
export function markdownToRichText(
  text: string,
  options?: RichTextOptions,
): notion.RichText[] {
  if (options?.extendedSyntax)
    return parseRichText(readExtended(text, options).root, options);
  const root = unified()
    .use(markdown)
    .use(gfm)
    .parse(stripObsidianComments(text));
  return parseRichText(root as unknown as md.Root, options);
}

export function markdownToSyncDocument(
  body: string,
  options?: SyncOptions,
  reader = new MarkdownReader(),
): SyncDocument {
  if (options?.extendedSyntax && !options.preserveLegacyRendering) {
    if (options.identityVersion === 1)
      throw new Error('extendedSyntax requires identityVersion 2');
    return buildSyncDocument(readExtended(body, options, reader).root, {
      ...options,
      identityVersion: 2,
    });
  }
  const source = stripObsidianComments(
    body,
    body.includes('%%') ? reader.literalRanges(body) : undefined,
  );
  const root = reader.takeRoot(source);
  if (options?.identityVersion === 2 && !options.preserveLegacyRendering)
    preserveSourceText(root, source);
  return buildSyncDocument(root as unknown as md.Root, options);
}

export function syncDocumentToBlocks(
  doc: SyncDocument,
  options?: SyncRenderOptions,
): notion.Block[] {
  return renderSyncDocumentToBlocks(doc, options);
}

export interface BlocksWithSyncOptions extends BlocksOptions {
  sync?: SyncOptions;
  assetMap?: SyncRenderOptions['assetMap'];
}

export function markdownToBlocksWithSync(
  body: string,
  options?: BlocksWithSyncOptions,
): {blocks: notion.Block[]; sync: SyncDocument} {
  const sync = markdownToSyncDocument(body, {
    ...options?.sync,
    extendedSyntax: options?.sync?.extendedSyntax ?? options?.extendedSyntax,
    callouts: options?.sync?.callouts ?? options?.callouts,
    strictImageUrls: options?.sync?.strictImageUrls ?? options?.strictImageUrls,
    enableEmojiCallouts:
      options?.sync?.enableEmojiCallouts ?? options?.enableEmojiCallouts,
  });

  return {
    blocks: renderSyncDocumentToBlocks(sync, {
      assetMap: options?.assetMap,
      strictImageUrls: options?.strictImageUrls,
      notionLimits: options?.notionLimits,
    }),
    sync,
  };
}

export {LIMITS, paragraph} from './notion/index.js';
export type {Block} from './notion/index.js';
export type {SyntaxOptions} from './markdown/types.js';
export type {
  SyncDocument,
  SyncFlatNode,
  SyncNode,
  SyncOptions,
  SyncRenderOptions,
} from './sync/index.js';
export * from './sync/diff.js';
