# Changelog

## 1.4.0 (2026-12-20)

- Reject repeated block IDs in saved mappings, append responses and interrupted uploads. Validate sibling continuity before resuming a batch.
- Compare Markdown table cell breaks without treating them as new rows. Support strict TypeScript NodeNext consumers.
- Add opt-in `extendedSyntax` for Markdown v2, Blocks, rich text and mapped sync. Existing calls keep the 1.3.2 rendering defaults.
- Support nested text styles, foreground and background colours, keyboard labels, hard breaks and image captions.
- Parse Obsidian callout aliases, custom callout styles, folded callouts, plain toggles and HTML details with optional H1–H4 toggle headings.
- Keep nested containers together during Markdown edits and segmentation. Track toggle children independently and update captions by image identity.
- Verify Markdown v2 annotations on the text they cover, so Notion can reorder emphasis, colours and links without triggering a false conflict.
- Match repeated images within stable sections, including long URLs saved with `imageRefHash`. An ambiguous insertion and caption edit returns `reasonCode: 'ambiguous-images'` with no operations.
- Extended block rendering uses identity v2. Keep the same syntax settings for retries and compare a verified baseline before changing settings on a synced page.

## 1.3.2 (2026-12-17)

### Markdown and block sync

- Plan Markdown v2 inserts and updates, including multiple disjoint edits. The planner checks for ambiguous matches and verifies that replaying the proposed edits produces the requested text.
- Measure serialized UTF-8 payloads, split large Markdown at top-level boundaries and compare saved content with the intended result. Preserve literal code and math when handling Obsidian comments, highlights and block IDs.
- Render simple callouts in Markdown v2. Support Unicode identities, explicit block IDs, level-four headings and images in lists with the v2 block renderer.
- Use `diffBlocks` to plan mapped changes. Validate the full append tree before writing, batch large tables and nested blocks, and retain confirmed mappings when a request fails.

### Compatibility and recovery

- Install with `npm install @jxpeng98/martian@1.3.2`. Node.js 22 or later and ESM are required. Existing root imports remain available alongside `/core`, `/markdown`, `/blocks`, `/upload` and `/legacy`.
- Block identities still default to v1. Opt in with `sync: {identityVersion: 2}` when converting a new document. Verify existing mappings against the unchanged source before migrating them.
- The host application must check remote changes, keep page IDs and save progress. After an uncertain response, verify the remote outcome before retrying. Pass only confirmed mappings to `resumeMappings`.
