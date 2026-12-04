# ADR: Code-preview bidirectional click-to-jump sync

Status: implemented

## Problem

在代码模式开启右侧实时对照预览时，代码编辑区（[CodePane.tsx](../../../../apps/web/src/ui/CodePane.tsx)）与书页预览区（[PreviewPane.tsx](../../../../apps/web/src/ui/PreviewPane.tsx)）的视口彼此独立。校对长章节（如含大量段落或 MathML 的 `ch010.xhtml`）时：

1. 在预览中发现错别字、链接问题或排版异常后，无法直接点中该位置跳回源码，只能手工靠搜索或目测行号翻找；
2. 在代码中点击某个标签、段落或公式时，右侧预览不会定位到对应渲染块，核对样式或结构时仍需手动滚动查找；
3. 预览 iframe 采用 `srcDoc` 渲染且未接管 `<a>` 点击，直接点击跨文件相对链接会导致导航异常。

## Decision

在代码模式的对照预览场景（`.xhtml` / `.html` / `.htm` 且分栏预览展开、未进入 AI 提案审阅）中，提供**纯侧挂、按需计算的双向点击定位**：

1. **按需侧挂式源码-DOM 映射（[sourceMap.ts](../../../../apps/web/src/preview/sourceMap.ts)）**：
   - 不在预览构建阶段向 XHTML 字符串注入定位属性，而是在点击触发时按需扫描 `<body>` 源码标签与文本段，并与预览 iframe 的真实 DOM 树按结构对齐（透明解包浏览器在 `<table>` 内隐式补齐的 `<tbody>`，兼容 `<math>` / `<svg>` 自闭合标签、HTML 实体、HTML5 容错重排与半编辑态残缺标签）。
   - **代码 → 预览**：根据源码原始字符偏移定位最内层对应 DOM 元素（元素间空白回退至就近兄弟元素，`<head>` 忽略，零尺寸元素向上回退至最近可见祖先，位于 `<math>` / `<svg>` 内部时整体高亮公式或矢量图根元素而非单个子字形），若预览尚有 180ms 防抖待刷新则先就地同步刷新再定位。
   - **预览 → 代码**：结合点击元素（以跨 iframe realm 安全的 `nodeType` 判定替代 `instanceof Element`）与浏览器 `caretPositionFromPoint` / `caretRangeFromPoint`（仅当 caret 文本节点落在点击元素内部时采用）反算点击文本在源码中的字符偏移（解码常见命名/数字实体并兼容 CRLF），配合 `mapSourceOffsetToLf`（[eol.ts](../../../../apps/web/src/editor/eol.ts)）精确落到 CodeMirror 文档偏移；图片/公式/空元素落至开标签起始位置。
2. **单击触发、拖选防误触与零循环**：
   - 代码区仅响应主按钮无修饰键单击且选区折叠（`from === to`），打字、方向键移动与程序化 `reveal` 不触发预览滚动；预览区仅响应主按钮单击且 `getSelection()` 折叠，不干扰划选文字发给 AI 助手或复制。
   - 预览区普通单击 `<a>` 阻止 iframe 默认导航并跳至源码中该 `<a>` 标签；`Alt + Click` `<a>` 复用 `onNavigate` 跟踪书内链接或锚点，与代码区既有的 `Alt + Click` 交互一致。
3. **居中偏上滚动与 1.2s 柔和瞬时高亮**：
   - 预览端将目标元素滚动至视口居中偏上（超过视口 60% 的高元素对齐至顶部下方约 15%），并施加 `data-booksmith-sync-flash="true"` 柔和淡出高亮（[render.ts](../../../../apps/web/src/preview/render.ts) 复用 Soft Craft Studio `--accent-subtle` / `--accent` 语义色，浅色 `#edecfe` / `#4338ca`、深色 `#1e1b4b` / `#9c97f4`，叠加 `outline` 以覆盖 `<img>` / `<math>` / `<hr>`，省略 100% 背景关键帧以平滑还原原背景色）。
   - 代码端居中滚动目标行、聚焦编辑器，并用 CodeMirror `StateEffect` + `StateField` 施加 1.2s `.cm-sync-flash` 行高亮（[theme.ts](../../../../apps/web/src/editor/theme.ts) 将 `.cm-activeLine` 透明背景限定为 `:not(.cm-sync-flash)`，并支持重复点击同一行切换关键帧重播，下次编辑或选区变化提前清除）。两侧均遵循 `prefers-reduced-motion`。
4. **常驻零开关**：点击触发天然不与自由滚动冲突，不在顶栏、工具条或设置中新增同步开关。

## Alternatives considered

**在 `DOMParser` 解析前向 XHTML 源码注入 `data-booksmith-loc` 属性。** 在文档顶部输入单个字符就会令后续所有节点的字节偏移偏移 +1，导致 [patchDocument.ts](../../../../apps/web/src/preview/patchDocument.ts) 的 `isEqualNode` 全面失效，并触发非 HTML 命名空间节点（`<math>` / `<svg>`）被整块重建，同时存在破坏畸形标签或命名空间的风险。

**连续滚动条比例联动（Scroll Sync）。** 会导致自由浏览预览或代码时另一侧被迫跳动，不得不引入锁/开关 UI，且在含图片、表格、公式的 EPUB 章节中按滚动比例对齐误差大，也不符合用户“点击定位”的诉求。

**预览双击触发或 `Ctrl/Cmd + Click` 修饰键触发。** 虽可进一步降低误触，但增加了发现与操作成本；通过“选区非空跳过 + 仅主按钮单击”即可在单次点击下避免与拖选/复制冲突。

**预览内放行同页 `#锚点` 跳转、仅拦截跨文件链接。** 会导致想点击脚注引用定位源码修改时无法直接点击链接文字；改为普通单击统一跳源码、`Alt + Click` 跟踪书内链接，更符合代码模式对照核查场景且与代码区交互统一。

**常驻高亮当前光标对应块。** 会一直在书页纸面上留下色块或侧边线，破坏 [Soft Craft Studio 设计系统](../design/2026-11-20-soft-craft-studio-ui.md) 与 [阅读基线排版决策](../design/2026-11-21-reader-typography-and-dark-adaptation.md) 的克制纸面阅读体验。

## Consequences

**交付与验收实测（2026-12-04）**

- `pnpm typecheck && pnpm build`：全仓 3 个包类型检查与构建通过（`apps/web` 2346 modules）。
- `pnpm test`：48 个测试文件、395 条单元测试全绿（含 `eol.test.ts` CRLF 双向映射、`sourceMap.test.ts` 6 条结构/实体/隐式 `<tbody>`/残缺标签映射、以及 `render.test.ts` 亮暗高亮样式守卫）。
- 对比度校验（`check_contrast.py`）：浅色 `#202028` on `#edecfe` `13.88:1`、`#4338ca` on `#ffffff` `7.90:1`；深色 `#ececf2` on `#1e1b4b` `13.59:1`、`#9c97f4` on `#1a1b24` `6.64:1`。
- Playwright E2E（`e2e/preview.spec.ts`、`e2e/editor.spec.ts`、`e2e/code-tools.spec.ts`）：19/19 通过，覆盖 `ch010.xhtml`（174KB 含 MathML）双向点击同步、不重载 iframe、预览拖选防误触、预览 `<a>` 普通单击跳源码与 `Alt+Click` 跟踪跨章链接、以及 180ms 防抖期内编辑后立即点击同步刷新。
- `node e2e/audit-shots.mjs`：输出 `audit: clean`（1440px、400px 与暗色模式零溢出、零断图、零报错）。

**已接受的代价与长期约束**

- **半编辑态畸形 XHTML 局部错位**：用户在代码区刚输入未闭合标签时，HTML5 解析器的容错修补树可能与词法扫描树局部偏离；通过父级兄弟标签前瞻对齐与二级前序补齐回退，保证不抛错且后续兄弟块迅速重新对齐。
- **跨实体与折行空白的文本字符偏移估算**：单段内存在复杂连续空白折叠与非标准命名实体时，字符偏移可能有极小误差，但稳定落在点击词句附近。
- **跨 iframe realm 事件目标判定**：预览 iframe 内的事件处理一律基于 `nodeType` 判定元素/文本节点，禁止用宿主窗口的 `instanceof Element` / `instanceof Node`。
- **与既有决策关系**：本决策与 [EPUB 编辑器 MVP 决策](2026-11-19-epub-editor-mvp.md)、[代码效率工具条决策](2026-11-21-code-productivity-and-command-palette.md) 及 [阅读基线排版决策](../design/2026-11-21-reader-typography-and-dark-adaptation.md) 正交互补，未替代或归档任何旧记录。
