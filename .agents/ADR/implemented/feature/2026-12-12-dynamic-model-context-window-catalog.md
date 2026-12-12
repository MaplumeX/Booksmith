# ADR: Dynamic models.dev context-window catalog, live provider/Ollama probing, per-model overrides & overflow recovery

Status: implemented

## Problem

在 [continuous multi-turn Agent sessions](2026-11-21-agent-session-continuity.md) 落地后，80% 自动压缩与上下文占用展示高度依赖对模型上下文窗口的准确识别，但既有实现存在以下系统性缺口：

1. **手写模型族正则表天然过时且易误判**：`KNOWN_MODEL_WINDOW_RULES` 写死约 18 条正则，既跟不上模型快速迭代（如 `claude-sonnet-4-6` 1M、`gpt-5.4` 1M、`deepseek-v4`、`kimi-k2.5/k3`、`glm-5`、`grok-4`、`MiniMax-M2.5/M3`），又存在明确误判（`gpt-4-32k` 落入 `8192`、`moonshot-v1-8k/32k` 落入 `128000`、`deepseek-reasoner` 写死 `64000`），且无法识别 Bedrock 等非 `/` 前缀格式。
2. **供应商真实元数据采集面窄且易脏**：仅在手动点击「拉取模型列表」并保存后采集 `/models`，且只读取 snake_case 字段并硬截断前 500 条；OpenAI / DeepSeek / Ollama 的 `/v1/models` 不返回上下文上限，Ollama 本地模型的真实窗口取决于 `POST /api/show` 的 `num_ctx` / `*.context_length`；切换模板或修改端点时未清理旧 `modelContextWindows` 映射。
3. **OpenAI 兼容流式缺失 `includeUsage: true`**：`createOpenAICompatible` 未请求 `stream_options.include_usage`，导致大量兼容端点流式期间无法返回真实 `inputTokens`，长期回退为字符估算。
4. **单预设粒度覆写与黑盒体验**：`profile.contextWindow` 覆写会同时覆盖同预设下的所有模型；设置页留空时不可见自动识别结果与来源；在发消息前切换模型时侧栏百分比仍显示上一轮 `lastContextWindow`；当识别偏大导致上游返回超窗错误时缺乏自愈与自学习。

## Decision

部分替代 [continuous multi-turn Agent sessions](2026-11-21-agent-session-continuity.md) §3 中的「内置模型名正则表 + 三级解析」条款，保留既有 80% 两级自动压缩、步骤内剪枝、累计待审阅提案与完整轨迹持久化契约：

### 1. Dynamic `models.dev` catalog replacing hardcoded regexes

- 新增 `apps/server/src/agent/modelCatalog.ts` 与打包离线快照 `apps/server/src/agent/modelCatalogSnapshot.json`（由 `pnpm --filter @booksmith/server catalog:sync` 从 `https://models.dev/api.json` 生成，覆盖 2,900+ 模型、约 85KB），完全移除手写 `KNOWN_MODEL_WINDOW_RULES`。
- 解析 `models.dev` 时按原厂优先（OpenAI / Anthropic / Google / DeepSeek / Alibaba / Moonshot / Zhipu / xAI / Mistral / MiniMax 等）→ 主流聚合平台 → 第三方中转取保守低位中位数消解冲突，防止异常中转站虚标 1M 污染基线。
- 服务端启动时同步加载离线快照（断网/内网立即可用），后台按 24 小时周期使用 `If-None-Match` ETag 静默刷新（通过 `MODEL_CATALOG_URL=off` 可显式关闭，测试环境默认关闭）；刷新结果合并覆盖内存目录并保留已退市模型 ID。
- 查找时统一剥离 OpenRouter `/` 前缀与 `:free` 等路由后缀、Google `models/` 前缀、Bedrock `us.anthropic.*-v1:0`、Vertex `@YYYYMMDD`、尾部日期戳及点/连字符小版本差异。

### 2. Live provider/Ollama probing & OpenAI-compatible `includeUsage`

- `createOpenAICompatible` 默认启用 `includeUsage: true`，确保兼容流式端点返回真实 `usage.inputTokens`。
- `extractModelContextWindows` 同时支持 snake_case、camelCase（如 Google `inputTokenLimit`、`contextWindow`）与嵌套 `limit.context` / `top_provider.context_length`，并在 `data` 为空数组时回退 `models`，存储上限提升至 5,000（落库优先保留已启用模型）。
- 新增 `probeOllamaModelContextWindow` 与 `probeModelContextWindowFromProvider`：针对 Ollama 端点调用 `POST /api/show` 读取 `parameters` 中的 `num_ctx`（优先）与 `model_info['*.context_length']`；在每轮对话前若当前模型尚无手动覆写且无缓存供应商窗口，执行一次短超时（2.5s）带 10 分钟 TTL 缓存的静默探测并异步回写 `model_context_windows_json`。
- 修改预设的 `baseUrl` 或 `provider` 且未提供新元数据时，服务端与前端同步清空陈旧的 `modelContextWindows`。

### 3. Five-tier priority with per-model overrides & transparent UI

- 迁移 `apps/server/drizzle/0010_mysterious_white_queen.sql` 为 `agent_profiles` 增量新增可空列 `model_context_overrides_json`，与供应商探测的 `model_context_windows_json` 彻底隔离，防止重新拉取模型冲掉用户手动覆写。
- 窗口解析升级为五级优先级：`model_override`（单模型手动覆写）→ `override`（预设默认覆写）→ `provider`（供应商 `/models`、Ollama `/api/show` 或超窗自学习）→ `catalog`（`models.dev` 动态目录）→ `default`（`128_000`）。
- `AgentProfileDto` 附带 `modelContextOverrides` 与每个启用模型的 `resolvedContextWindows`，并新增 `POST /api/agent/context-window/resolve` 供设置页编辑草稿时实时展示当前模型窗口与来源；模型 chip 上直接显示紧凑窗口徽标并支持点击就地单模型覆写；`AgentPanel` 切换模型后立即按新模型解析窗口重算展示上限与百分比。

### 4. Runtime context-overflow auto-recovery & limit learning

- `parseContextWindowExceededError` 解析 OpenAI / vLLM / LiteLLM / DeepSeek / Ollama / Anthropic / Google Gemini 等上游 400/413/422 超窗报错中的真实上限与请求 token 数。
- `runAgentTurn` 在流式尚未产出可见文本/思考/工具调用前遭遇超窗错误时，自动按解析出的真实上限（或保守降窗 75%）强制执行一次 Tier 2 自动压缩并无缝重试（最多 1 次）；若报错披露了明确上限，通过 `learnedContextWindow` 自动写回 `agent_profiles.model_context_windows_json`，后续轮次直接生效。

## Alternatives considered

**继续扩充并人工维护手写模型名正则表**。无法跟上高频新模型发布与多部署窗口差异，且会不断引入类似 `gpt-4-32k -> 8192` 的隐蔽误判。放弃。

**仅靠运行期在线请求 `models.dev`，不打包离线快照**。Booksmith 为自托管应用，用户可能部署在离线内网或受限网络环境；缺失本地快照会导致启动即全面回退 `128_000`。采用「内置精简快照 + 后台 ETag 定时刷新」双保险。

**将单模型手动覆写混入 `model_context_windows_json`**。再次点击「拉取模型列表」或后台探测写回时会覆盖用户手工值，边界不清。单独新增可空列 `model_context_overrides_json`，职责清晰且完全兼容存量预设。

## Consequences

**验收结果（2026-12-12）**

- 全仓类型检查与生产构建：`pnpm -r typecheck && pnpm -r build` 全部通过（`core` / `server` / `web` 2347 modules 均 0 错）。
- 核心与前端单测：`pnpm test` **49 个文件、402 条单测全部通过**。
- 服务端单测与集成测试：`pnpm --filter @booksmith/server test` **8 个文件、86 条测试全部通过**（覆盖 5 级优先级、`models.dev` ETag 刷新与中位数抗污染、camelCase `/models` 与 Ollama `/api/show` 探测、`include_usage` 请求头、超窗错误解析与自动降窗压缩重试、按模型覆写持久化与切换端点清脏）。

**代价与已知限制**

- **首次未知模型的短时静默探测**：在未提前拉取模型列表且首次使用某模型时，服务端可能多一次最长 2.5s 的元数据探测请求；命中后即缓存 10 分钟并落库，后续轮次零额外开销。
- **部分非标准中转不兼容 `stream_options.include_usage`**：绝大多数 OpenAI 兼容服务已支持该标准字段；若遇极老旧中转拒收该字段，可关注后续是否需要针对错误自动降级。
- **单轮无历史超窗无法压缩**：若单条用户输入本身已超过模型真实上限且历史为空，超窗重试无法进一步缩短历史并会如实报错，但解析出的 `learnedContextWindow` 仍会落库供后续参考。
