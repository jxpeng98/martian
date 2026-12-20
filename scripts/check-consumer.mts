import {
  markdownToBlocksWithSync,
  type BlockDiffResult,
  type SyncBlockRecord,
  type SyntaxOptions,
} from '@jxpeng98/martian';
import {syncDocumentToBlocks} from '@jxpeng98/martian/blocks';
import {hashContent} from '@jxpeng98/martian/core';
import {toNotionEnhancedMarkdownV1} from '@jxpeng98/martian/legacy';
import {toNotionEnhancedMarkdown} from '@jxpeng98/martian/markdown';
import {appendBlocksDeep, type BlockChildrenAppendClient} from '@jxpeng98/martian/upload';

declare const client: BlockChildrenAppendClient;
const syntax: SyntaxOptions = {extendedSyntax: true};
const note = '> [!tip]- Title\n> ![Caption](https://example.org/image.png)';
const {sync} = markdownToBlocksWithSync(note, {sync: syntax});
const image: Pick<SyncBlockRecord, 'imageRefHash'> = {
  imageRefHash: hashContent(sync.flat[1].identity.plainText),
};
const conflict: BlockDiffResult['reasonCode'] = 'ambiguous-images';
toNotionEnhancedMarkdown(note, syntax);
toNotionEnhancedMarkdownV1(note);
await appendBlocksDeep(client, 'page', syncDocumentToBlocks(sync));
