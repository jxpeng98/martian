# Martian 如何为 Share to NotionNext 生成同步计划

下文以 Share to NotionNext `2.9.0` 固定使用的 `@jxpeng98/martian@1.3.2` 为基线。Martian 1.4.0 保留这些默认行为，新增了可按页面启用的扩展语法。

## 1.4.0 扩展语法

同一页的分类、Markdown v2 转换和 Block 转换应传入同一份选项。以下示例分别生成两种可选的输出，实际同步只使用当前页面对应的一种。

```ts
const syntax = {extendedSyntax: true};
const source = '> [!warning]- 备份 ^backup\n> <u>先保存</u>，再检查 ==**附件**==。';
const {requiresBlocks, needsIdentityCheck} = analyzeMarkdown(source, syntax);
const {blocks, sync} = markdownToBlocksWithSync(source, {sync: syntax});
if (sync.diagnostics.some(d => d.level === 'error')) throw new Error('请检查块标识');
const markdown = requiresBlocks ? undefined : toNotionEnhancedMarkdown(source, syntax);
```

对应的 Markdown v2 正文如下。

```xml
<toggle color="yellow_bg">
⚠️ 备份

<u>先保存</u>，再检查 <span color="yellow_bg"><b>附件</b></span>。
</toggle>
```

Block 路径会生成一个 `toggle` 和一个独立的 `paragraph` 子块。标题的显式标识是 `backup`。修改正文时父块保持 `keep`，子块可单独 `patch`。图片说明来自 Markdown 的替代文本，留空时取可选标题。只修改说明可以复用图片 ID，清空时发送空的 `caption` 数组。

- 普通 Callout 保留图标、颜色和独立正文。折叠标记 `+`、`-` 都生成带图标前缀的彩色 Toggle，展开状态由 Notion 控制。`> [!toggle] 标题` 和 `<details>` 可生成普通 Toggle。`<summary>## 标题</summary>` 可生成二级折叠标题。
- Markdown v2 路径以最外层容器为编辑与分段边界。若单个容器超出预算，分段返回 `undefined`。未解析的双链、本地附件、无法转换的 HTML 等应交给 Block 路径。分类结果为 `requiresBlocks` 时，扩展模式下直接调用 Markdown 格式化函数会抛错。
- 扩展语法默认关闭。开启后使用身份版本 2。旧版身份迁移期间，`preserveLegacyRendering` 优先。宿主应随基线保存语法选项和自定义 Callout 配置，恢复中断请求时沿用原配置。对旧页启用前先校验远端基线并检查差异，尤其注意原 Callout 转为 Toggle 可能需要替换该块。

**选择入口时先看要保留什么。** 一次性转换可用 `markdownToBlocks` 或 `markdownToRichText`。更新已有页面时，如果只需定位正文变化，使用 Markdown 计划。如果要复用具体的远端块 ID，使用同步树和块计划。两类计划都依赖宿主提供可信的远端基线。

### Markdown v2 回读和块 ID

Notion 可能把链接外的高亮和加粗移入链接文字，也可能交换斜体和下划线的嵌套顺序。`equivalentMarkdown` 按文字实际覆盖的样式核对结果，仍检查链接目标、颜色和样式范围。内容等价不能证明块 ID 相同，需要另外读取块树。

使用 `2026-12-01` 版 API 实测，在同一次 Markdown v2 更新中清空图片说明并删除紧随图片的段落，图片 URL 保持不变，图片 ID 却发生了变化。同一请求内拆成两个更新范围也复现了这个现象。Share to NotionNext 的开发版先保留可匹配图片的原说明并同步其他改动，保存进度后回读页面，确认内容未变再提交新说明。独立使用 Martian 的宿主也需要在两次请求之间校验页面。Blocks 路径按原 ID 更新图片、删除目标段落。

同一 URL 出现多次时，先按未变化且可唯一定位的段落或标题划分区间。Blocks 还会区分父块。区间内数量相同时按出现顺序配对，交换说明视为修改原位置的图片。Markdown v2 在交换相邻图片说明时会先清空受影响的说明，保存进度并核对远端结果，再写入目标说明。两次请求之间说明可能短暂为空。若第二次请求中断，保留本地目标正文并重试同步即可。

数量变化时，用未变化且唯一的图片说明继续划分区间。相同说明的重复图片仅在能唯一对齐时复用 ID。若同时增删和修改导致对应关系不明确，Blocks 的 `diffBlocks` 返回空操作和 `reasonCode: 'ambiguous-images'`。宿主应暂停写入，先单独同步能区分各张图片的说明，再单独同步增删操作。不要为此自动重建页面。

保存 Blocks 同步记录时，请为图片额外记录 `imageRefHash: hashContent(node.identity.plainText)`，使用完整的原始引用计算。原有 `matchText` 仍可只保存前 256 个字符。读取旧记录时，如果相同前缀对应不同长 URL，先同步未改动的原文以补齐摘要，再修改图片。

## 1. 先确定输入和路径

Share to NotionNext 在 `Upload2Notion.buildSyncPayload()` 中分离 frontmatter，解析已关联笔记的链接，去除公开正文之外的注释，把本地附件转换成占位符并保存文件信息。Martian 不访问 Vault。插件使用包根导出，下表按子入口列出对应实现。

| 入口 | 输入和返回值 | 调用方的责任 |
| --- | --- | --- |
| [core](../src/markdown/obsidian.ts) | `MarkdownReader.literalRanges` 返回代码、公式的原文区间 | 一次转换共用一个 reader。内容改写后重新取区间，避免沿用旧偏移 |
| [markdown](../src/markdown/notion.ts) | `analyzeMarkdown` 返回 `requiresBlocks` 和 `needsIdentityCheck` | 结合附件和历史引擎选路。已有块映射或待恢复的块操作时继续走 Block |
| [blocks](../src/blocks.ts) | `markdownToSyncDocument` 返回节点、层级、渲染信息和诊断 | 有块标识时先查重，即使最终使用 Markdown。若改写可能拆开带标识的段落，还要检查原文 |
| [upload](../src/notion/upload.ts) | `appendBlocksDeep` 调用传入的客户端，返回路径与已创建块的映射 | 提供客户端、认证和版本头，核实写入结果并持久化 |
| [legacy](../src/legacy.ts) | `toNotionEnhancedMarkdownV1` 复现旧版转换结果 | 迁移旧 Markdown 基线时比对历史哈希 |

`requiresBlocks` 和 `needsIdentityCheck` 可以独立为真。例如 `==集合== ^gate` 仅需检查标识，确认无重复后可输出 `<span color="yellow_bg">集合</span>`。两个段落同时使用 `^gate` 会产生 `duplicate-explicit-anchor` 错误，插件停止写入。

## 2. Markdown 路径按完整段落定位

[planMarkdownEdit](../src/markdown/edit.ts) 的第一个参数是已核对的远端 Markdown，第二个是本地经过 `toNotionEnhancedMarkdown` 转换的目标文本。不相邻的修改可放进同一个 `content_updates` 数组。宿主必须检查全部区间，负责添加 `markdown_version: "v2"` 并处理响应。

```js
import {planMarkdownEdit, toNotionEnhancedMarkdown} from '@jxpeng98/martian/markdown';

const remote = '集合地点在北门。\n\n周六出发。';
const target = toNotionEnhancedMarkdown('集合地点在北门。\n\n周日出发。');
console.log(planMarkdownEdit(remote, target));
```

| 相对上述远端内容的变化 | 返回结果 |
| --- | --- |
| 原文不变 | `undefined` |
| 将周六改成周日 | `update_content`，只匹配「周六出发。」 |
| 在末尾另起一段「带上地图。」 | `insert_content`，位置为 `end` |
| 在两段之间插入「带上地图。」 | `insert_content`，位置为 `before_content`，锚点为「周六出发。」 |

默认模式下，简单的顶层 Callout 会生成 `<callout>`，保留标题和正文。折叠、嵌套、未知类型和复杂子块仍走 Block。`markdownBudget` 计算 JSON 字符串的 UTF-8 字节数并按非空行估算块数。`segmentMarkdown` 在语法树顶层节点之间分段，无法安全拆分时返回 `undefined`，由宿主选择 Block 或停止。

多区间计划将两端唯一且顺序一致的未修改段落作为边界，校验目标唯一性和替换之间的相互影响，再本地重放。单个计划最多尝试 50 个独立区间。若无法确认，先移除相同的前后段落，再尝试唯一匹配。遇到重复段落时扩大上下文，必要时匹配整份旧正文。这个回退仍是有匹配条件的 `update_content`。强制重建用的 `replace_content` 由插件在用户确认后单独发出。

写入后，宿主可用 `equivalentMarkdown` 比较预期正文与 v2 回读。它先检查文本是否完全相同，再按语法树比较列表层级、表格、代码、公式、链接和格式，允许已识别的等价写法。代码和公式中的空行也不会被当成更新区间的边界。警告与页面 ID 仍由宿主核对。

## 3. Block 路径先确定身份，再比较内容

[同步树](../src/sync/build.ts)从 Markdown 语法树生成。每个节点同时携带用于匹配的身份、用于比较的内容哈希和用于生成 Notion 块的渲染信息。树结构表达父子关系，`flat` 便于按键查找。插件用 `syncDocumentToBlocks` 渲染，再验证节点与块能逐层一一对应，得到 `blocksByKey`。

- **节点身份。** [identityVersion 2](../src/sync/identity.ts) 下，`周六出发。 ^day` 的 `syncKey` 为 `root/explicit/day`。改成周日后，键保留，`contentHash` 改变。`subtreeHash` 还反映子树变化。Notion 的 `blockId` 来自远端响应，保存在宿主的映射里。
- **同级匹配。** [diffBlocks](../src/sync/diff.ts) 依次寻找两边唯一的显式标识、块类型与内容哈希组合、语义键。从候选中选取保持相对顺序的一组锚点，再按类型和文本相似度对齐空隙。移动可能导致重新创建。
- **操作选择。** 已匹配且类型和内容相同用 `keep`，兼容且可原位更新用 `patch`，否则用 `replace`。新增节点用 `append`，未保留的旧节点用 `delete`。若映射不安全，`requiresFullReplace` 表示增量计划不可用，宿主应停止并提示用户。

例如，已走 Block 路径的页面中有两个段落。用 B0、B1 指代真实远端 ID。

| 原有段落 | 当前段落 | 计划 |
| --- | --- | --- |
| 周六出发。 ^day | 周日出发。 ^day | `patch B0` |
| 带上地图。 | 带上地图。 | `keep B1` |
| 无 | 带水。 | `append`，成功后记录新 ID |

这里假定已有可信映射。从 Markdown 首次切换到 Block 时，插件另用 `MarkdownAdoption.ts` 验证所有旧块是否都能唯一对应，且只接受保留和追加。上例中的 `patch` 必须等切换完成后再做，或在切换前先通过 Markdown 同步文字。

## 4. 执行与恢复由宿主协调

插件将同级连续追加分组。Martian 深层追加助手按每批最多 100 个直接子块和 500,000 字节预算拆分请求，父块创建后再用返回的 ID 追加下层内容。宿主可用 `beforeAppend` 记录待发请求，用 `onAppend` 收集已确认的路径映射。失败时从 `AppendBlocksDeepError.partial` 和 `failedPath` 开始核对，只把已确认的结果作为 `resumeMappings` 传回。参见 [Notion 追加子块接口](https://developers.notion.com/reference/patch-block-children)。

三个版本号各管一件事。插件常规请求使用 [Notion-Version 2026-12-01](https://developers.notion.com/guides/get-started/upgrade-guide-2026-12-01)，`markdown_version` 选择正文语法，`identityVersion` 选择本地节点身份算法。库默认保留旧身份算法，插件创建新映射时显式指定 2。迁移旧块记录前，插件会用旧算法复现并核对节点，再用 `preserveLegacyRendering` 保持原有渲染单元。

修改后可运行 `pnpm test`。重点用例见[文本计划](../test/markdown-edits.spec.ts)、[标记处理](../test/obsidian-markup.spec.ts)、[块身份和渲染](../test/sync-v2.spec.ts)与[分批追加](../test/upload.spec.ts)。验证插件集成时还需核对插件 `package.json` 与锁文件中固定的 npm 版本。
