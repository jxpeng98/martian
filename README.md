# Martian: Markdown to Notion Parser

Convert Markdown and GitHub Flavoured Markdown to Notion API Blocks, RichText, and sync metadata.

[![Node.js CI](https://github.com/jxpeng98/martian/actions/workflows/ci.yml/badge.svg)](https://github.com/jxpeng98/martian/actions/workflows/ci.yml)
[![Code Style: Google](https://img.shields.io/badge/code%20style-google-blueviolet.svg)](https://github.com/google/gts)

Martian is a Markdown parser to convert any Markdown content to Notion API block or RichText objects. It
uses [unified](https://github.com/unifiedjs/unified) to create a Markdown AST, then converts the AST into Notion
objects.

## Installation

Use Node.js 22 or later and an ESM project.

```sh
npm install @jxpeng98/martian@1.4.0
```

See the [1.4.0 release notes](https://github.com/jxpeng98/martian/blob/master/CHANGELOG.md) for compatibility and migration details.

## Extended syntax in 1.4

Enable `extendedSyntax` on a new document to use the same syntax in [Notion-flavored Markdown v2](https://developers.notion.com/guides/data-apis/notion-flavored-markdown) and [Blocks](https://developers.notion.com/reference/block). Pass the same options to the classifier and the renderer. The option is off by default so existing pages keep their 1.3.x rendering and sync mappings.

```ts
import {
  analyzeMarkdown, markdownToBlocksWithSync, toNotionEnhancedMarkdown,
  type SyntaxOptions,
} from '@jxpeng98/martian';

const syntax: SyntaxOptions = {
  extendedSyntax: true,
  callouts: {review: {title: 'Review', emoji: '📘', color: 'blue_background'}},
};
const source = [
  '> [!review]- **Checklist**',
  '> <u>Read</u> the ==**notes**==.',
  '>',
  '> ![Figure 1](https://example.org/figure.png)',
].join('\n');
const {blocks, sync} = markdownToBlocksWithSync(source, {sync: syntax});
if (sync.diagnostics.some(d => d.level === 'error')) throw new Error('Invalid sync tree');
if (!analyzeMarkdown(source, syntax).requiresBlocks) {
  const markdown = toNotionEnhancedMarkdown(source, syntax);
  // Use this string for a Markdown v2 page, or use blocks for a mapped page.
}
```

| Input | Output |
| --- | --- |
| `==**bold**==`, `<u>`, `<mark>`, `<b>`, `<i>`, `<s>` | Combined highlighting, underline and emphasis, including links |
| `<span color="red">`, `<span style="background-color: blue">` | Text or background colour. Hex and RGB values approximate a Notion colour. Only one colour applies per run. |
| `<kbd>Ctrl</kbd>`, `<br>` | Inline code and hard breaks, including breaks in table cells |
| `> [!note] Title` | Callout with a separate title and nested Markdown children. Aliases include `summary`, `hint`, `faq`, `check`, `error` and `cite`. |
| `> [!warning]- Title`, `> [!tip]+ Title` | Coloured toggle with an emoji prefix. Both signs create the same foldable structure. Notion controls the initial expansion state. |
| `> [!toggle] Title` | Plain toggle |
| `<details>` with `<summary>Title</summary>` | Nested toggle. Use `<summary>## Title</summary>` for a toggle heading (H1–H4). Place the closing `</details>` on its own line after the body. |
| `![Figure](image.png)` | Image caption from the alt text, falling back to the optional Markdown title. Resolve local images in the host before writing. |

`markdownToBlocks`, `markdownToRichText`, `markdownToSyncDocument`, and `isNotionMarkdownV2Safe` also accept `syntax`. Extended block rendering selects identity v2. Explicit v1 plus extended syntax is rejected. `preserveLegacyRendering` takes precedence during key-only migrations.

Keep the rendering options, custom callouts and engine with each page's baseline. Changing them can change hashes or turn a callout into a toggle. Finish pending writes first and inspect the diff against a verified baseline before opting in on a mapped page. With extended syntax enabled, the Markdown formatter throws for input classified as requiring Blocks, including unresolved wiki links, unsupported HTML and mixed inline images.

## Markdown-first sync

See [Martian 如何为 Share to NotionNext 生成同步计划](./docs/sync-pipeline.md) for a Chinese walkthrough of Markdown edits, block matching and recovery.

Use `@jxpeng98/martian/markdown` to classify prepared text and plan a single Markdown v2 write. Resolve local links and attachments in your host application first. Always check the fetched page against your saved remote baseline before sending an edit.

```ts
import {analyzeMarkdown, planMarkdownEdit, toNotionEnhancedMarkdown} from '@jxpeng98/martian/markdown';

const source = 'First\n\nUpdated';
const {requiresBlocks, needsIdentityCheck} = analyzeMarkdown(source);
if (!requiresBlocks && !needsIdentityCheck) {
  const edit = planMarkdownEdit('First\n\nOriginal', toNotionEnhancedMarkdown(source));
  if (edit) {
    const body = {...edit, markdown_version: 'v2'};
    // PATCH /v1/pages/{page_id}/markdown with this JSON body.
  }
}
```

An unchanged document produces no edit. The planner can append new paragraphs, insert before a unique top-level paragraph or update one or more matching ranges. It expands ambiguous ranges and can fall back to matching the complete remote text. Never replay an uncertain insert without checking the result. Treat incomplete responses and unmatched edits as conflicts.

| Import path | Use |
| --- | --- |
| `/core` | Scope a `MarkdownReader` to one conversion, reuse literal ranges, strip Obsidian comments and hash content. |
| `/markdown` | Analyze syntax, format Markdown v2, plan edits, split large payloads and compare saved content. |
| `/blocks` | Build a sync document, render blocks and plan mapped changes with `diffBlocks`. |
| `/upload` | Validate and batch nested appends with a caller-supplied client. |
| `/legacy` | Reproduce v1 Markdown hashes when migrating an existing baseline. |

The package root still exports the original functions. For notes with block IDs, validate `markdownToSyncDocument(source, {identityVersion: 2}, reader).diagnostics` before writing. For a page with existing block mappings, keep using its mapped engine. Pass its root keys and records to `diffBlocks` together with the new sync document, indexed blocks and mapping safety flag. The host owns page identity, conflict handling, retries and durable checkpoints.

Designed to make using the Notion SDK and API easier. The deep append helper uses the current `position` request shape; clients supply their own Notion API version header.

### Block identities and resumable uploads

Use `sync: {identityVersion: 2}` to enable Unicode identities, content-independent Obsidian block IDs, list images and hard breaks, and fourth-level headings. Version 1 remains the default so existing stored mappings keep their keys and rendering. Upgrade stored mappings only after verifying the unchanged legacy document; `preserveLegacyRendering: true` can generate v2 keys without changing legacy render units.

The v2 renderer preserves the complete document by default. Duplicate block IDs produce error diagnostics; repeated semantic identities require explicit IDs for unambiguous incremental edits. The caller must inspect diagnostics before writing. Deep append validates the entire tree, batches by count and UTF-8 payload size, and handles large tables. `AppendBlocksDeepError` exposes confirmed mappings and the failed path; verified `resumeMappings` continue a partially completed append. Unknown write outcomes must be confirmed remotely before resuming.

The installed SDK does not yet declare `heading_4`; Martian includes its documented wire type and retains compatibility with official SDK clients. Live tests with API `2026-03-11` and `2026-12-01` verified H4 creation and a fourth-level bullet update preserving all block IDs. Check other configured API versions separately.

### Test Martian independently

Run `pnpm test` for compilation, unit tests and lint. The [standalone suite](./test/standalone.spec.ts) replays 2,400 deterministic edits and checks literal handling, byte limits, ambiguous IDs and validation before the first write.

Run `pnpm check:package` to unpack a local tarball and run a Node.js consumer against the root export and all five subpaths. It uses the installed dependencies and a simulated append client. It checks 11 stop and resume points in a document with a four-level list and table, compiles a strict TypeScript NodeNext consumer and checks the archive contents and embedded sources. Neither command requires Obsidian or a Notion token.

### Supported Markdown Elements

- All inline elements (italics, bold, strikethrough, inline code, hyperlinks, equations)
- Lists (ordered, unordered, checkboxes) - to any level of depth
  - Notion blocks support deeper nesting, but the `append block children` API only allows up to two levels of nesting per request payload
- All headers (legacy rendering maps levels >= 3 to H3; sync v2 maps levels >= 4 to H4)
- Code blocks, with language highlighting support
- Block quotes
  - Supports GFM alerts (e.g. [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION])
  - Supports Notion callouts when blockquote starts with an emoji (optional, enabled with `enableEmojiCallouts`)
  - Automatically maps common emojis and alert types to appropriate background colors
  - Preserves formatting and nested blocks within callouts
- Tables
- Equations
- Images
  - Inline images are split into paragraph segments and asset blocks in their original order
  - Image URLs are validated when rendering Notion image blocks; invalid external image URLs are inserted as text for you to fix manually
- Files and PDFs in the sync pipeline
  - Asset nodes can be preserved in the sync tree and later resolved through an `assetMap`
  - PDFs render to Notion `pdf` blocks; known non-image attachments render to Notion `file` blocks

## Usage

### Basic usage:

The package exports block/rich-text helpers plus sync-aware APIs, which you can import like this:

```ts
import {
  appendBlocksDeep,
  markdownToBlocks,
  markdownToRichText,
  markdownToSyncDocument,
  syncDocumentToBlocks,
  markdownToBlocksWithSync,
} from '@jxpeng98/martian';
```

Here are a couple of examples:

```ts
markdownToRichText(`**Hello _world_**`);
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "type": "text",
    "annotations": {
      "bold": true,
      "strikethrough": false,
      "underline": false,
      "italic": false,
      "code": false,
      "color": "default"
    },
    "text": {
      "content": "Hello "
    }
  },
  {
    "type": "text",
    "annotations": {
      "bold": true,
      "strikethrough": false,
      "underline": false,
      "italic": true,
      "code": false,
      "color": "default"
    },
    "text": {
      "content": "world"
    }
  }
]
</pre>
</details>

```ts
markdownToBlocks(`
hello _world_ 
*** 
## heading2
* [x] todo

> 📘 **Note:** Important _information_

> Some other blockquote
`);
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "paragraph",
    "paragraph": {
      "rich_text": [
        {
          "type": "text",
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          },
          "text": {
            "content": "hello "
          }
        },
        {
          "type": "text",
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": true,
            "code": false,
            "color": "default"
          },
          "text": {
            "content": "world"
          }
        }
      ]
    }
  },
  {
    "object": "block",
    "type": "divider",
    "divider": {}
  },
  {
    "object": "block",
    "type": "heading_2",
    "heading_2": {
      "rich_text": [
        {
          "type": "text",
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          },
          "text": {
            "content": "heading2"
          }
        }
      ]
    }
  },
  {
    "object": "block",
    "type": "to_do",
    "to_do": {
      "rich_text": [
        {
          "type": "text",
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          },
          "text": {
            "content": "todo"
          }
        }
      ],
      "checked": true
    }
  },
  {
    "type": "callout",
    "callout": {
      "rich_text": [
        {
          "type": "text",
          "text": {
            "content": "Note:"
          },
          "annotations": {
            "bold": true,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          }
        },
        {
          "type": "text",
          "text": {
            "content": " Important "
          }
        },
        {
          "type": "text",
          "text": {
            "content": "information"
          },
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": true,
            "code": false,
            "color": "default"
          }
        }
      ],
      "icon": {
        "type": "emoji",
        "emoji": "📘"
      },
      "color": "blue_background"
    }
  },
  {
    "type": "quote",
    "quote": {
      "rich_text": [
        {
          "type": "text",
          "text": {
            "content": "Some other blockquote"
          },
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          }
        }
      ]
    }
  }
]
</pre>
</details>

### Sync-aware usage

If you need stable identities for block diffing or attachment upload workflows, use the sync APIs instead of only calling `markdownToBlocks()`. The sync runtime avoids Node-only built-ins so the same parser can run in Obsidian mobile and browser bundles.

#### `markdownToSyncDocument()`

Build a sync-aware intermediate tree with:

- `syncKey`: stable logical identity
- `contentHash`: whether the current node content changed
- `subtreeHash`: whether the current node or any descendant changed
- `source`: optional source range derived from mdast positions
- `diagnostics`: warnings about unsupported or degraded sync behavior

```ts
const sync = markdownToSyncDocument(`# Title

Paragraph

![](attachments/report.pdf)`);

console.log(sync.root[0].syncKey);
console.log(sync.flat.map(node => node.nodeType));
```

#### `markdownToBlocksWithSync()`

Parse once and get both the final blocks and the sync tree:

```ts
const {blocks, sync} = markdownToBlocksWithSync(markdown, {
  strictImageUrls: true,
  sync: {
    includeSourceRange: true,
  },
});
```

#### `syncDocumentToBlocks()`

Render a previously-built sync tree into final Notion blocks. This is useful when attachments are uploaded after parsing and you want to keep `syncKey` stable while swapping in the uploaded URLs.

```ts
const sync = markdownToSyncDocument(markdown);

const blocks = syncDocumentToBlocks(sync, {
  assetMap: {
    'attachments/report.pdf': {
      url: 'https://cdn.example.com/notion/report.pdf',
      kind: 'pdf',
    },
    'attachments/spec.docx': {
      url: 'https://cdn.example.com/notion/spec.docx',
      kind: 'file',
      name: 'spec.docx',
    },
  },
});
```

#### Stable vs opaque sync nodes

Current high-quality sync keys are generated for:

- headings
- paragraph segments
- bulleted / numbered / todo list items
- image / pdf / file assets
- quotes / callouts
- dividers

These nodes currently render correctly but are treated as opaque sync regions, so diffing should rebuild the subtree if they change:

- tables
- code blocks
- equations
- table of contents blocks

### Working with blockquotes

Martian supports three types of blockquotes:

1. Standard blockquotes:

```md
> This is a regular blockquote
> It can span multiple lines
```

2. GFM alerts (based on [GFM Alerts](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#alerts)):

```md
> [!NOTE]
> Important information that users should know

> [!WARNING]
> Critical information that needs attention
```

3. Emoji-style callouts (optional) (based on [ReadMe's markdown callouts](https://docs.readme.com/rdmd/docs/callouts)):

```md
> 📘 **Note:** This is a callout with a blue background
> It supports all markdown formatting and can span multiple lines

> ❗ **Warning:** This is a callout with a red background
> Perfect for important warnings
```

#### GFM Alerts

GFM alerts are automatically converted to Notion callouts with appropriate icons and colors:

- NOTE (📘, blue): Useful information that users should know
- TIP (💡, green): Helpful advice for doing things better
- IMPORTANT (☝️, purple): Key information users need to know
- WARNING (⚠️, yellow): Urgent info that needs immediate attention
- CAUTION (❗, red): Advises about risks or negative outcomes
- INFO (📘, blue): General context or clarifications
- TODO (📝, gray): Tasks that need to be completed
- SUCCESS (✅, green): Highlights positive outcomes or completions
- QUESTION (❓, purple): Raises open questions or items needing clarification
- FAILURE (❌, red): Calls out broken flows or unsuccessful attempts
- DANGER (☠️, red): Signals critical problems that demand immediate action
- BUG (🐛, orange): Marks known issues or defects
- EXAMPLE (🧪, blue): Provides illustrative examples or sample usage
- QUOTE (💬, gray): Emphasizes notable quotes or references

#### Obsidian Callouts

Obsidian-style callouts (e.g. `[!info]`, `[!warning]-`, `[!bug] Custom title`) are detected automatically and rendered as Notion callouts. The marker can be lowercase or uppercase, and any text after the marker becomes the callout title/body (if you omit a title, a sensible default is inserted). The following Obsidian callout types are supported:

`info`, `todo`, `tip`, `success`, `question`, `warning`, `failure`, `danger`, `bug`, `example`, `quote`

#### Emoji-style Callouts

By default, emoji-style callouts are disabled. You can enable them using the `enableEmojiCallouts` option:

```ts
const options = {
  enableEmojiCallouts: true,
};
```

When enabled, callouts are detected when a blockquote starts with an emoji. The emoji determines the callout's background color. The current supported color mappings are:

- 📘 (blue): Perfect for notes and information
- 👍 (green): Success messages and tips
- ❗ (red): Warnings and important notices
- 🚧 (yellow): Work in progress or caution notices

All other emojis will have a default background color. The supported emoji color mappings can be expanded easily if needed.

If a blockquote doesn't match either GFM alert syntax or emoji-style callout syntax (when enabled), it will be rendered as a Notion quote block.

##### Examples

Standard blockquote:

```ts
markdownToBlocks('> A regular blockquote');
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "quote",
    "quote": {
      "rich_text": [
        {
          "type": "text",
          "text": {
            "content": "A regular blockquote"
          }
        }
      ]
    }
  }
]
</pre>
</details>

GFM alert:

```ts
markdownToBlocks('> [!NOTE]\n> Important information');
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "callout",
    "callout": {
      "rich_text": [
        {
          "type": "text",
          "text": {
            "content": "Note"
          }
        }
      ],
      "icon": {
        "type": "emoji",
        "emoji": "📘"
      },
      "color": "blue_background",
      "children": [
        {
          "type": "paragraph",
          "paragraph": {
            "rich_text": [
              {
                "type": "text",
                "text": {
                  "content": "Important information"
                }
              }
            ]
          }
        }
      ]
    }
  }
]
</pre>
</details>

Emoji-style callout (with `enableEmojiCallouts: true`):

```ts
markdownToBlocks('> 📘 Note: Important information', {
  enableEmojiCallouts: true,
});
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "callout",
    "callout": {
      "rich_text": [
        {
          "type": "text",
          "text": {
            "content": "Note: Important information"
          }
        }
      ],
      "icon": {
        "type": "emoji",
        "emoji": "📘"
      },
      "color": "blue_background"
    }
  }
]
</pre>
</details>

### Working with Notion's limits

Sometimes a Markdown input would result in an output that would be rejected by the Notion API: here are some options to deal with that.

#### An item exceeds the children or character limit

By default, the package will try to resolve these kind of issues by re-distributing the content to multiple blocks: when that's not possible, `martian` will truncate the output to avoid your request resulting in an error.  
If you want to disable this kind of behavior, you can use this option:

```ts
const options = {
  notionLimits: {
    truncate: false,
  },
};

markdownToBlocks('input', options);
markdownToRichText('input', options);
```

Deeply nested list blocks are still produced by the parser. If you send them to Notion through `PATCH /v1/blocks/{block_id}/children`, note that Notion's official API only accepts up to two nested levels in a single append request, so deeper trees must be appended in multiple requests.

To upload a deeply nested tree produced by `martian`, use `appendBlocksDeep()`. It appends only the current level in each request, then recursively appends child levels with the created parent block IDs:

```ts
import {Client} from '@notionhq/client';
import {appendBlocksDeep, markdownToBlocks} from '@jxpeng98/martian';

const notion = new Client({auth: process.env.NOTION_API_KEY});
const blocks = markdownToBlocks(`
- Level 1
  - Level 2
    - Level 3
      - Level 4
`);

const result = await appendBlocksDeep(
  notion,
  process.env.NOTION_PAGE_ID!,
  blocks,
  {position: {type: 'end'}},
);

// Every created block is paired with its zero-based path in the input tree.
console.log(
  result.blockMappings.map(({path, block}) => ({path, id: block.id})),
);
```

`appendBlocksDeep()` uses the Notion `2026-03-11` `position` shape (`start`, `end`, or `after_block`) and chunks sibling appends to the current maximum of 100 children per request. The legacy `after` option remains accepted and is converted to `after_block`. Before matching returned blocks to input paths, it verifies that the response contains the same number of blocks and that every returned block has an ID; malformed responses fail before `onAppend` is called.

`beforeAppend` runs before each actual request and receives its `parentId`, `position`, `children`, and input `paths`. A callback can omit the argument. Already confirmed `resumeMappings` do not trigger the callback.

#### Manually handling errors related to Notions's limits

You can set a callback for when one of the resulting items would exceed Notion's limits. Please note that this function will be called regardless of whether the final output will be truncated.

```ts
const options = {
  notionLimits: {
    // truncate: true, // by default
    onError: (err: Error) => {
      // Something has appened!
      console.error(err);
    },
  },
};

markdownToBlocks('input', options);
markdownToRichText('input', options);
```

### Working with images

If an image has an invalid external URL, the Notion API will reject the whole request. `martian` prevents this issue by converting unresolved image blocks into text, so that requests stay valid and you can fix the links later.

This validation happens when rendering final Notion blocks:

- `markdownToBlocks()` applies it immediately
- `syncDocumentToBlocks()` applies it when projecting a `SyncDocument`

If you want to disable this behavior, you can use this option:

```ts
const options = {
  strictImageUrls: false,
};
```

Default behavior:

```ts
markdownToBlocks('![](InvalidURL)');
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "paragraph",
    "paragraph": {
      "rich_text": [
        {
          "type": "text",
          "annotations": {
            "bold": false,
            "strikethrough": false,
            "underline": false,
            "italic": false,
            "code": false,
            "color": "default"
          },
          "text": {
            "content": "InvalidURL"
          }
        }
      ]
    }
  }
]
</pre>
</details>

`strictImageUrls` disabled:

```ts
markdownToBlocks('![](InvalidURL)', {
  strictImageUrls: false,
});
```

<details>
<summary>Result</summary>
<pre>
[
  {
    "object": "block",
    "type": "image",
    "image": {
      "type": "external",
      "external": {
        "url": "InvalidURL"
      }
    }
  }
]
</pre>
</details>

### Working with attachments in the sync pipeline

`markdownToSyncDocument()` preserves Markdown assets as sync nodes even when they are not yet valid Notion URLs. This is useful when another tool uploads local files first and only later knows the final Notion-compatible URL.

Known behavior:

- image extensions such as `.png`, `.jpg`, `.webp` are treated as image assets
- `.pdf` is treated as a Notion `pdf` block
- known document/media/archive extensions such as `.docx`, `.md`, `.mp4`, `.zip` are treated as Notion `file` blocks
- unresolved local assets will fall back to text when rendered without an `assetMap` in strict mode

Example:

```ts
const sync = markdownToSyncDocument('![](attachments/spec.docx)');

const blocks = syncDocumentToBlocks(sync, {
  assetMap: {
    'attachments/spec.docx': {
      url: 'https://cdn.example.com/notion/spec.docx',
      kind: 'file',
      name: 'spec.docx',
    },
  },
});
```

#### Sync options

`markdownToSyncDocument()` and `markdownToBlocksWithSync()` accept these sync-specific options:

- `includeSourceRange`: include mdast-derived source positions in each sync node
- `keyStrategy`: use `"semantic"` or `"semantic-with-position"` fallback keys
- `textAnchorLength`: control how much normalized text is used to build semantic anchors
- `slugify`: customize slug generation
- `normalizeText`: customize text normalization before semantic-key generation
- `explicitAnchorPattern`: extract explicit anchors from text with a regex
- `extractExplicitAnchor`: provide a custom explicit-anchor extractor

`syncDocumentToBlocks()` and `markdownToBlocksWithSync()` also accept:

- `assetMap`: map original asset refs to uploaded URLs and optional `kind` / `name`
- `strictImageUrls`: keep strict external image validation enabled or disabled during final block rendering

### Non-inline elements when parsing rich text

By default, if the text provided to `markdownToRichText` would result in one or more non-inline elements, the package will ignore those and only parse paragraphs.  
You can make the package throw an error when a non-inline element is detected by setting the `nonInline` option to `'throw'`.

Default behavior:

```ts
markdownToRichText('# Header\nAbc', {
  // nonInline: 'ignore', // Default
});
```

<details>
<summary>Result</summary>
<pre>
[
  {
    type: 'text',
    annotations: {
      bold: false,
      strikethrough: false,
      underline: false,
      italic: false,
      code: false,
      color: 'default'
    },
    text: { content: 'Abc', link: undefined }
  }
]
</pre>
</details>

Throw an error:

```ts
markdownToRichText('# Header\nAbc', {
  nonInline: 'throw',
});
```

<details>
<summary>Result</summary>
<pre>
Error: Unsupported markdown element: {"type":"heading","depth":1,"children":[{"type":"text","value":"Header","position":{"start":{"line":1,"column":3,
"offset":2},"end":{"line":1,"column":9,"offset":8}}}],"position":{"start":{"line":1,"column":1,"offset":0},"end":{"line":1,"column":9,"offset":8}}}  
</pre>
</details>

---

Built with 💙 by the team behind [Fabric](https://tryfabric.com).

<img src="https://static.scarf.sh/a.png?x-pxid=79ae4e0a-7e48-4965-8a83-808c009aa47a" />

### Obsidian source preservation

For identity v2, block sync renders block HTML and footnote or reference definitions as source text. It keeps the corresponding reference markers. Legacy identity rendering is unchanged. `markdownLiteralRanges(source)` returns half-open UTF-16 offset pairs for code and math, including nested fences. Use the same source string for scanning and slicing.
