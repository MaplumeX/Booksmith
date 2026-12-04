# ADR: EPUB 3 footnote and endnote authoring workflow

Status: implemented

## Problem

电子书（尤其是社科、学术、译注类中文书籍）频繁使用脚注与尾注，但 Booksmith 此前缺少专门的脚注编排能力：

1. **手工配对易错**：作者需手动在正文插入上标 `<a epub:type="noteref" id="fnref-1" href="#fn-1">`，再在文末建立对应的 `<aside epub:type="footnote" id="fn-1">` 与回跳链接；一旦中间增删一条脚注，全章或全书编号与 `id`/`href` 都需要人工重排。
2. **缺少 `xmlns:epub` 命名空间兜底**：新建空白书章节（[create.ts](../../../../packages/core/src/create.ts)）与许多 EPUB 2 章节的 `<html>` 根标签未声明 `xmlns:epub="http://www.idpf.org/2007/ops"`，直接写入 `epub:type` 会导致严格 XML 良构校验报错。
3. **校对体验割裂**：可视化模式中点击上标只能看到裸链接地址，无法原地查看或修改文末脚注正文，也无法安全地按需联动清理失效脚注。
4. **内置 AI 助手无法原子插入或批量重排脚注**：依赖通用 `edit_file` 手改多处 `id`/`href` 容易遗漏或编号错乱。

## Decision

在阶段 1 [样式底座与双模基础排版增强](2026-12-04-editor-typesetting-and-style-workflow.md) 之上，交付前后端同构的 EPUB 3 脚注引擎、双模编辑器原地脚注编辑工作流与内置 AI 助手脚注工具：

### 1. `@booksmith/core` EPUB 3 脚注引擎（[footnotes.ts](../../../../packages/core/src/footnotes.ts)）
- **命名空间与良构守卫**：`ensureEpubNamespace` 在写入 `epub:type` 前自动确保 `<html>` 声明 `xmlns:epub="http://www.idpf.org/2007/ops"`，完整保留既有属性与行尾风格。
- **标准存储与旧书兼容解析**：默认在章末维护 `<section epub:type="footnotes" class="footnotes">`，每条脚注使用 `<aside epub:type="footnote" id="fn-N"><p>... <a href="#fnref-N" class="footnote-backref" aria-label="返回正文">↩</a></p></aside>`，正文插入 `<sup><a epub:type="noteref" id="fnref-N" href="#fn-N">[N]</a></sup>`；同时 `scanChapterFootnotes` 兼容解析既有书稿中的 `<ol>/<li>`、`<div>`、`<p>` 脚注定义容器（跨章链接自动识别为只读跳转）。
- **插入位置与防嵌套保护**：`alignOffsetSafely` 自动绕开 `<math>`/`<svg>`/`<video>`/`<audio>` 保护岛以及既有脚注上标区间，避免在相邻上标处二次插入时嵌套进已有 `<sup><a ...>`。
- **4 种编号风格与单章/全书重编号**：支持 `bracket`（`[1]`，默认）、`plain`（`1`）、`circled`（`①`）、`asterisk`（`*`）；提供 `renumberChapterFootnotes` 与 `renumberBookFootnotes`（支持 `book` 全书连续递增与 `per-chapter` 按章从 1 起编，并同步迁移跨章 `#id` 锚点引用）。
- **原地正文编辑与安全删除**：提供 `insertFootnoteAtOffset`、`updateFootnoteBody` 与 `removeFootnoteReference(xhtml, matcher, { deleteDefinition })`，默认仅移除正文上标引用而不静默删除脚注正文；当用户显式开启 `deleteDefinition: true` 且该定义位于本章内时同步清理 `<aside>` 并在节空时移除空 `<section>`。

### 2. 双模编辑器与原地脚注编辑体验（`apps/web`）
- **可视化模式插入与原地浮条（[WysiwygPane.tsx](../../../../apps/web/src/ui/WysiwygPane.tsx)）**：
  - 在 `+`「插入排版元素」Popover 与命令面板提供「插入脚注」，使用行内空元素哨兵 `<br class="booksmith-footnote-sentinel" />` 复用 `@booksmith/core` 的 `insertFootnoteAtOffset`（保障代码与可视化产出字节一致、自动补齐 `<html>` 的 `xmlns:epub` 且保留可视化撤销栈），并禁止在脚注区内部嵌套插脚注。
  - 点击正文 `noteref` 上标时进入专属脚注上下文浮条（`.wysiwyg-context-footnote`）：展示当前编号徽标、原地正文输入框 +「保存注释」、「跳到文末」定位、以及带二次确认 Popover 的「移除引用」（附默认未勾选的「同时删除对应脚注正文」复选框）；跨章注释则优雅降级为「打开目标」。
- **代码工具条、命令面板与重编号弹窗**：
  - [CodeToolbar.tsx](../../../../apps/web/src/ui/CodeToolbar.tsx) 新增脚注 Popover（输入正文 + 选风格 + 快捷入口「重排编号…」）；[Editor.tsx](../../../../apps/web/src/routes/Editor.tsx) 在 `Mod+K` 命令面板注册「插入 EPUB 3 脚注」「重排本章脚注编号…」「重排全书脚注编号…」。
  - 新增 [RenumberFootnotesDialog.tsx](../../../../apps/web/src/ui/RenumberFootnotesDialog.tsx)，支持选择「仅当前章 / 全书连续编号 / 全书按章从 1 编号」与 4 档风格并实时预览影响脚注数，执行后原子压入工作区 20 步结构撤销栈（提示条一键撤销可完整还原所有受影响章节）。
- **阅读基线样式（[render.ts](../../../../apps/web/src/preview/render.ts)）**：在零权重 `:where(...)` 阅读基线补充 `section[epub\:type~="footnotes"]`、`aside[epub\:type~="footnote"]`、`a[epub\:type~="noteref"]` 与 `a.footnote-backref` 样式，并在可视化模式提供上标悬停点击反馈。

### 3. 内置 AI 助手阶段 2 同步（Core + Server + Web）
- 新增写入工具 `insert_footnote`（支持 `afterText` 或 `line` 定位，自动补齐 `xmlns:epub` 并做严格 XML 校验）与 `renumber_footnotes`（支持单章或全书 `book` / `per-chapter` 重编号与 4 档风格），总工具数从 29 增至 31（11 只读 + 20 写入），同步注册至 [agentTools.ts](../../../../packages/core/src/agentTools.ts)、[runner.ts](../../../../apps/server/src/agent/runner.ts)、[systemPrompt.ts](../../../../apps/server/src/agent/systemPrompt.ts) 与 [agentTimeline.ts](../../../../apps/web/src/state/agentTimeline.ts)。

## Alternatives considered

- **在引用段落正下方内嵌 `<aside epub:type="footnote">`** ：虽在源码中就近可见，但在不支持隐藏 `<aside>` 的传统阅读器中会打断正文阅读流，影响阅读体验。
- **全书统一创建独立 `endnotes.xhtml` 尾注章**：会把常规单章编辑、拆章与合章耦合为跨文件尾注迁移，留作后续按需扩展。
- **固定仅用纯数字 `1` 且删除引用时自动静默删脚注正文**：无法满足中文书籍 `[1]`/`①` 常见规范，且静默删正文容易造成不可预期的内容损失。

## Consequences

**验收实测（2026-12-04）**

- `pnpm -r typecheck && pnpm -r build`：全仓 3 个包类型检查与生产构建通过（`apps/web` 2344 modules）。
- `pnpm test`（`vitest run`）：46 个测试文件、383 条单元测试全部通过（含新增 `footnotes.test.ts` 5 条与 `agentTools.test.ts` 脚注集成测试）。
- `pnpm --filter @booksmith/server test`：8 个测试文件、82 条服务端集成测试全部通过（校验 31 个 Agent 工具注册与连续会话自动压缩）。
- `pnpm playwright test e2e/footnotes.spec.ts e2e/typesetting.spec.ts e2e/wysiwyg.spec.ts e2e/code-tools.spec.ts`：20/20 端到端用例全绿（含新增 `e2e/footnotes.spec.ts` 3 条）；`node e2e/audit-shots.mjs` 输出 `audit: clean`。

**已接受的代价与长期约束**

- 任何写入 `epub:type` 的功能都必须先经 `ensureEpubNamespace` 守卫 `<html>` 声明 `xmlns:epub="http://www.idpf.org/2007/ops"`，防止空白书或旧 EPUB 2 章节在严格 XML 校验下失败。
- 可视化模式中对脚注执行全文档 XHTML 更新（插入/保存注释/移除引用）需通过 `applyFullXhtmlMutation` 同步 `liveSession.current.xhtml` 与 `<html>` 属性，同时合并 `undoStack` 保留可视化 `Mod+Z` 撤销体验。
- 独立全书尾注章 `endnotes.xhtml` 自动维护、拆合章跨文件尾注迁移与嵌套脚注继续明确排除在本阶段范围之外。
