# ADR: Semantic section reading (`read_section`) and heading size metrics for Agent

Status: implemented

## Problem

在 [内置 Agent 编校工具箱](2026-11-22-agent-book-editing-toolkit.md) 提供 `get_toc`、`scan_headings` 与 `read_file` 后，Agent 虽能查看/编辑目录并扫描正文 `<h1>`–`<h6>` 及其起始行号，但要「单独读取某个标题或目录项下的内容」仍存在三类明显摩擦：

1. **必须两步手工拼装边界**：Agent 需先调 `scan_headings` 或 `get_toc` + `list_anchors` 自行推算起止行号，再调 `read_file({ startLine, endLine })`，消耗多余工具步数且易算错层级边界。
2. **单行压缩 XHTML 无法按行切片**：当整章被压在同一行时，所有标题的 `line` 相同，`startLine`/`endLine` 无法切出单个小节；在只读 `ask` 模式下又不能调用 `format_file` 展开源码。
3. **伪标题与跨文件 TOC 章节覆盖不足**：大量真实 EPUB 用 `<p class="title">` 充当伪标题（`scan_headings` 无法识别），或让单个一级目录项跨多个 spine 文件；同时 `scan_headings` 缺少小节体量信息（`endLine`/`charCount`），Agent 难以提前识别空过渡页或超长小节。

## Decision

在 `@booksmith/core`、`apps/server` 与 `apps/web` 全链路新增面向书籍语义结构的只读工具 `read_section`，并补齐 `scan_headings` 的小节范围与字数指标（总工具数由 31 增至 32：12 只读 + 20 写入，不新增数据库表或运行时依赖）：

### 1. `@booksmith/core` 源码偏移切片与标题体量计算（[sections.ts](../../../../packages/core/src/sections.ts)、[tocGenerate.ts](../../../../packages/core/src/tocGenerate.ts)）

- 新增纯文本偏移级扫描原语 `findBodySpan`、`findHeadingSpans`、`computeHeadingSectionMetrics`、`findAnchorSpan` 与 `trimSectionEndBoundary`：跳过注释、CDATA、`<head>`/`<style>`/`<script>`，按真实源码字符偏移而非换行符确定起止边界，同时兼容多行格式化与单行压缩 XHTML；在多行包裹结构（如 `<section>`/`<div>`）中自动回收紧贴下一标题前的未闭合外层起始标签，并在锚点嵌套于 `<h1>`–`<h6>` 内部（如 `<h2><a id="..."></a>标题</h2>`）时自动回溯至标题开始标签。
- `ScannedHeading` 新增可选 `endLine`（该标题下至下一个同级/上级标题或 `</body>` 前的最后非空白行号）与 `charCount`（该标题下正文的可见字数，不含标题本身，空标题页为 `0`），由 `scanBookHeadings` 与 `scan_headings` 工具统一返回。

### 2. 新增只读工具 `read_section`（[agentTools.ts](../../../../packages/core/src/agentTools.ts)、[runner.ts](../../../../apps/server/src/agent/runner.ts)）

- 支持三种互斥寻址入口，直接复用现有只读工具返回值：
  - `tocPath: number[]`（取自 `get_toc` 的节点 `path`）：自动切片至下一个同级或上级 TOC 条目之前；兼容伪标题、空 `href` 目录容器节点（回落首个子项）与跨多个 spine 文件的逻辑章节；末项默认止于其子树最远 spine 文件，避免误扫未入目录的版权页/封底。
  - `headingKey: string`（取自 `scan_headings` 的 `key`，如 `OEBPS/Text/ch01.xhtml#3`）：按 `h1`–`h6` 层级精确切片至下一个 `level <= 当前层级` 的标题之前。
  - `path` + `anchorId`（取自 `list_anchors`）：锚点位于标题内时复用标题层级边界；位于 `<section>`/`<article>`/`<aside>` 时止于匹配闭合标签；其他块级元素优先对齐同文件下一个 TOC 锚点，否则止于下一个 `h1`–`h6` 或正文末尾。
- 输出复用 24KB 读窗上限与 `view: "text" | "raw"`：默认 `view: "text"`（带原始 `L行号|`、`[h1]`–`[h6]`、`[公式]` 与 `[图片]` 标记，支持 `blockOffset` 翻页）；需要改代码时可传 `view: "raw"`（保留行号与多行缩进、单行压缩文件精确切小节源码，支持 `charOffset` 翻页）；返回值附带 `files`、`startLine`/`endLine`、`totalCharCount`、`subHeadings` 与 `childTocEntries`（均设上限防体积膨胀）以便模型决定下钻或直达编辑。
- 同步更新系统提示词（[systemPrompt.ts](../../../../apps/server/src/agent/systemPrompt.ts)）、服务端 `runner.ts`（含 `ask` 模式只读工具注册、步骤摘要与存储截断键）及前端时间线中文标签（[agentTimeline.ts](../../../../apps/web/src/state/agentTimeline.ts)）。

## Alternatives considered

- **将 `tocPath` / `headingKey` / `anchorId` 参数直接并入 `read_file`**：`read_file` 已有 7 个面向单文件/行/块的互斥参数，再叠加跨文件语义切片会让 schema 约束模糊、增加模型传参出错率；拆分为单文件读取 `read_file` 与语义小节读取 `read_section` 职责更清晰。
- **同步新增 `edit_section`（按标题整节覆写）**：EPUB 正文常内嵌 `<math>`、脚注双向链接与排版 class，整节覆写风险高且审阅 diff 噪音大；通过 `read_section(..., view: "raw")` 定位源码后继续使用现有 `edit_file` 精准替换加 XML 校验更稳妥。

## Consequences

- Agent 只读工具扩充至 12 个（总工具 32 个），在 `ask` 只读顾问模式下同样可直接按标题、TOC 节点或锚点精准读取单行压缩章节中的指定小节。
- `read_section` 的 `tocPath` 边界依赖 TOC 顺序与 spine 顺序一致；若某书目录本身乱序或指向缺失文件/锚点，工具返回明确错误或跳过无效边界项，不会静默错读。
- `scan_headings` 现对每章额外做一次线性扫描以计算 `endLine`/`charCount`，开销与章节字节数呈线性且无 DOM 额外分配，对常规 EPUB 耗时可忽略。
