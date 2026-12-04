# ADR: Editor typesetting enhancements and CSS class-driven style workflow

Status: implemented

## Problem

在完成[可视化校对模式](2026-11-20-wysiwyg-editing-mode.md)、[代码效率与命令面板](2026-11-21-code-productivity-and-command-palette.md)与[章节结构与资源工具](2026-11-21-chapter-structure-and-resource-tools.md)后，Booksmith 的电子书排版工作流仍存在四类突出缺口：

1. **可视化模式排版能力薄弱且缺少粘贴防脏机制**：[WysiwygPane.tsx](../../../../apps/web/src/ui/WysiwygPane.tsx) 仅支持 `p`/`h1`–`h4`、`strong`/`em`/`code`/`sup`/`sub`、链接与裸 `<img>`，缺少列表、引文、代码块、分隔线、分页符、`<del>`/`<mark>`/`<ruby>` 与特殊字符入口；同时未拦截 `paste` 事件，从外部富文本或网页复制内容会直接带入大量 `style`、`class` 与 `mso-*` 脏标记并序列化进 EPUB XHTML。
2. **缺少段落控版与图文组合能力**：对齐方式（左/中/右/两端对齐）、取消首行缩进、悬挂缩进、场景分节符、强制分页以及 `<figure>` + `<figcaption>` 图注与百分比宽度预设均需手敲标签与 CSS；选中图片时看不到原始像素与体积，也无法原地替换。
3. **CSS Class 工作流割裂**：新建样式表仅产出空白注释文件；编辑者无法在可视化模式浏览或挂载当前章已关联 CSS 中定义的 `.class`，代码模式也缺少 `class`、`href` 与 `src` 的 EPUB 感知补全，导入字体后仍需手写 `@font-face`。
4. **内置 AI 助手缺乏样式洞察与字体/模板原子工具**：[agentTools.ts](../../../../packages/core/src/agentTools.ts) 尚不能列出全书 CSS 类名及规则摘要，也不能按出版级预设创建样式表或自动生成 `@font-face` 声明。

## Decision

在遵循 [Soft Craft Studio 设计系统](../design/2026-11-20-soft-craft-studio-ui.md) 与既有保真边界的前提下，交付前后端同构的 CSS 样式底座与双模基础排版增强：

### 1. 零依赖 CSS 样式工作流与出版级预设（`@booksmith/core`）
- **CSS 类名提取器（[cssStyles.ts](../../../../packages/core/src/cssStyles.ts)）**：纯 TypeScript 解析 CSS 文本，提取普通类选择器（`.class`）及其声明列表与中文简短摘要，跳过注释、属性选择器、`@font-face`/`@page`/`@keyframes` 块并递归进入 `@media`/`@supports`，统一服务 WYSIWYG 样式选择器、CodeMirror 自动补全与 Agent `inspect_styles`。
- **4 套出版级 CSS 预设 + 空白默认项**：[stylesheets.ts](../../../../packages/core/src/stylesheets.ts) 的 `createBlankStylesheet` 支持可选 `preset` 参数（`blank` / `modern-zh` / `academic` / `classic-en` / `vertical-zh`），开箱提供中文现代社科/小说、学术公式、英文经典衬线与中文竖排古籍排版规则；[LinkStylesheetsDialog.tsx](../../../../apps/web/src/ui/LinkStylesheetsDialog.tsx) 的新建样式表入口支持选择预设（并修正了弹窗打开期间新建样式表后重算 `initialStates` 误清空勾选态的问题）。
- **语义 CSS 工具类优先落盘**：对齐（`.align-left` / `.align-center` / `.align-right` / `.align-justify`）、缩进（`.noindent` / `.hanging-indent`）、分节与分页（`.scene-break` / `.page-break`）以及图文布局（`.figure-block` / `.img-w100` / `.img-w80` / `.img-w60` / `.img-w40`）统一通过无专有前缀的语义类名写入 XHTML，并由 `ensureUtilityClasses` 幂等追加缺失规则至当前章关联列表中的最后一份本地样式表（绝不覆写用户已定义的同名规则）；CSS 变更通过就地更新 `texts` 与 `book.archive.entries` 同步至预览与可视化 `iframe` 而不重载光标。若当前章尚未关联任何 CSS，弹出 [StylesheetRequiredDialog.tsx](../../../../apps/web/src/ui/StylesheetRequiredDialog.tsx) 引导一键创建预设或关联已有 CSS（可选应用至全书）后自动续行原排版动作。
- **`@font-face` 规则生成**：`buildFontFaceRule` 与 `appendFontFaceToStylesheet` 自动计算相对路径、`format(...)` 与默认 `font-family` 并幂等写入目标 CSS，前端提供 [FontFaceDialog.tsx](../../../../apps/web/src/ui/FontFaceDialog.tsx)（文件树字体右键与命令面板触发）。

### 2. 可视化模式排版补齐与粘贴净化（`apps/web`）
- **智能粘贴净化（[wysiwygPaste.ts](../../../../apps/web/src/editor/wysiwygPaste.ts)）**：拦截 `paste` 事件，外部 HTML 经白名单净化器仅保留干净语义结构（`p`/`h1`–`h6`/`blockquote`/`ul`/`ol`/`li`/`pre`/`code`/`strong`/`em`/`sup`/`sub`/`del`/`mark`/`ruby`/`rt`/`a`/`br`/`hr`/`figure`/`figcaption`），剥离内联 `style`、外来 `class`、`mso-*` 与不安全链接；`Mod+Shift+V` 执行纯文本粘贴；同文档内部复制通过 `data-booksmith-internal="true"` 保留干净语义类。
- **单行工具条 + 4 组 Radix Popover**：保持 [WysiwygPane.tsx](../../../../apps/web/src/ui/WysiwygPane.tsx) 单行无框工具条形态，常驻块级下拉（正文/H1–H4/引用/代码块）、加粗/斜体、无序/有序列表（支持 `Tab`/`Shift+Tab` 嵌套升降）、**更多行内 Popover**（行内代码/上标/下标/删除线/高亮/注音/清除格式）、**对齐与缩进 Popover**、**样式类 Popover**（展示已关联 CSS 类名与规则摘要及自定义增删）、链接/插图（支持勾选带图注 `<figure>` 与宽度预设）、**插入排版元素 Popover**（分隔线/场景分节/强制分页/4 组特殊字符）、拆章与撤销/重做。
- **图文组合与图片上下文浮条**：选中图片时上下文浮条展示原始像素尺寸（复用 `probeImageDimensions` 及自然宽高兜底）与体积、宽度预设胶囊（`原始`/`100%`/`80%`/`60%`/`40%`）、图注 Popover（添加/编辑/移除 `<figcaption>`，不破坏原单输入框交互）、`alt` 编辑、原地替换书内图片与删除；并支持在样式表引导重载 `iframe` 后按 `data-booksmith-src` 重新定位活动 `<img>`。

### 3. 代码模式增强与 EPUB 感知自动补全（`apps/web`）
- 在 `apps/web/package.json` 显式声明既有锁文件版本 `@codemirror/autocomplete@^6.20.4`，在 [epubCompletion.ts](../../../../apps/web/src/editor/epubCompletion.ts) 与 [CodePane.tsx](../../../../apps/web/src/ui/CodePane.tsx) 中通过 `htmlLanguage.data.of` 挂载 EPUB 补全源：输入 `class="..."` 提示关联 CSS 类名与摘要，输入 `href="..."` 提示书内章节与 `#id` 锚点，输入 `src="..."` 提示书内图片相对路径。
- 在 [codeActions.ts](../../../../apps/web/src/editor/codeActions.ts)、[CodeToolbar.tsx](../../../../apps/web/src/ui/CodeToolbar.tsx) 与命令面板补齐 `pre` 代码块、`del`/`mark`/`ruby`、带图注 `<figure>`、场景分节符、强制分页、块级语义工具类切换与「插入基础表格（3×3 含 `<thead>`）」骨架；在 [render.ts](../../../../apps/web/src/preview/render.ts) 补齐 `del`、`ruby rt`、`p.scene-break` 与 `div.page-break` 零权重阅读基线。

### 4. 内置 AI 助手阶段 1 同步（Core + Server + Web）
- 扩展 `create_stylesheet` 支持可选 `preset` 参数；新增只读 `inspect_styles`（加入 `AGENT_READ_ONLY_TOOL_NAMES`，只读工具 10 → 11）与写入 `add_font_face`（总工具数 27 → 29），同步注册至 [agentTools.ts](../../../../packages/core/src/agentTools.ts)、[runner.ts](../../../../apps/server/src/agent/runner.ts)、[systemPrompt.ts](../../../../apps/server/src/agent/systemPrompt.ts) 与 [agentTimeline.ts](../../../../apps/web/src/state/agentTimeline.ts)。

## Alternatives considered

- **直接写内联 `style="..."` 落盘对齐/缩进/图片宽度**：虽无需检查或更新样式表，但会在整本书 XHTML 中散布大量重复内联样式，难以全局统一改版，且违背 EPUB 精排与暗色自适应最佳实践。
- **无关联 CSS 时静默自动创建 `styles/booksmith.css`**：省去一次弹窗确认，但未经用户同意就改写 OPF manifest 与章节 `<head>`，透明度不足且容易产生意外文件。
- **WYSIWYG 升级为双行常驻富文本工具栏**：减少一次 Popover 展开，但固定侵占额外垂直视野并违背 Soft Craft Studio 无框单行纸面原则。
- **本阶段同步实现可视化表格行列与合并单元格编辑**：`contentEditable` 表格选区与 `colspan`/`rowspan` 边界复杂度极高，违背 Booksmith 既有的「复杂结构切代码模式处理」原则，故先提供代码模式插表骨架并将可视化表格编辑延后。
- **合并阶段 2（EPUB 3 脚注全流程）到同一交付**：单次改动面与回归范围过大，拆分为带 `Depends on:` 的独立阶段可使样式与基础排版先行落地验收。

## Consequences

**验收实测（2026-12-04）**

- `pnpm -r typecheck && pnpm -r build`：全仓 3 个包类型检查与生产构建通过（`apps/web` 2342 modules）。
- `pnpm test`（`vitest run`）：45 个测试文件、377 条单元测试全部通过（含新增 `cssStyles.test.ts`、`wysiwygPaste.test.ts`、`wysiwygDom.test.ts`、`epubCompletion.test.ts` 及扩展的 `agentTools.test.ts`、`codeActions.test.ts`、`shortcuts.test.ts`、`tokens.test.ts`）。
- `pnpm --filter @booksmith/server test`：8 个测试文件、82 条服务端集成测试全部通过。
- `pnpm playwright test e2e/typesetting.spec.ts e2e/wysiwyg.spec.ts e2e/code-tools.spec.ts`：17/17 端到端用例全绿（含新增 `e2e/typesetting.spec.ts` 5 条）；`node e2e/audit-shots.mjs` 输出 `audit: clean`。

**已接受的代价与长期约束**

- CodeMirror 的 EPUB 补全必须通过 `htmlLanguage.data.of` 挂载而非 `EditorState.languageData.of`，否则 `@codemirror/lang-html` 活跃时会屏蔽根级 fallback 补全源。
- 对未关联 CSS 的章节应用排版工具类会触发 `StylesheetRequiredDialog` 并修改 `<head>` 与 OPF，导致可视化 `iframe` 重载一次；图片上下文操作通过 `resolveLiveImage` 按 `data-booksmith-src` 重新绑定活动节点保证续行一致。
- 可视化表格行列编辑、多视口/分页仿真预览、脏稿批量洗版留作后续阶段；EPUB 3 脚注工作流已在 [EPUB 3 脚注工作流](2026-12-04-epub3-footnote-workflow.md) 落地。
