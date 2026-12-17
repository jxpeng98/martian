import {describe, expect, it} from 'vitest';
import {
  analyzeMarkdown,
  toNotionEnhancedMarkdown,
  markdownToBlocksWithSync,
} from '../src/index.js';

describe('literal safety on both engines', () => {
  it.each([
    '````md\n```\n    -   x\n```\n````',
    '$$\n    -  x\n$$',
    '    print("==demo==")  ^sample',
    '``a ` ==literal== ^code``',
    '~~~md\n![[demo.png]]\n> [!tip]\n~~~',
    '`[[笔记]]` and $x^2$',
    '```md\n[ref]: x\n<unknown/>\n^id\n```',
  ])('preserves %s', source => {
    expect(toNotionEnhancedMarkdown(source)).toBe(source);
    expect(analyzeMarkdown(source)).toEqual({
      requiresBlocks: source.startsWith('    '),
      needsIdentityCheck: false,
    });
  });

  it('still recognizes markup outside literals', () => {
    const source = '`[[ref]]` and ==text== ^real';
    expect(analyzeMarkdown(source).needsIdentityCheck).toBe(true);
    expect(toNotionEnhancedMarkdown(source)).toBe(
      '`[[ref]]` and <span color="yellow_bg">text</span>',
    );
    expect(analyzeMarkdown(source + '\n\n[[real]]').requiresBlocks).toBe(true);
  });

  it('leaves trailing literal IDs intact in block rendering', () => {
    const {sync, blocks} = markdownToBlocksWithSync(
      '`code ^x`\n\n`code ^x`\n\n$y ^x$',
      {sync: {identityVersion: 2}},
    );
    expect(sync.root.map(node => node.identity.explicitKey)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(JSON.stringify(blocks)).toContain('code ^x');
  });
});
