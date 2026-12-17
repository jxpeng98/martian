# Changelog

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
