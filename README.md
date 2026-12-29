# magpie-pascal

将 **Pascal Editor**（[`editor.pascal.app`](https://editor.pascal.app)）接入 **[Magpie](https://usemagpie.ai)**（同时兼容 OpenCode 1.x）的 Provider 插件，零第三方依赖，开箱即用。

让你在 Claude Code、Claude Desktop、Codex、OpenCode、Cline 等任意连接到 Magpie 网关的客户端中直接使用 Pascal 的 **Claude 5.6**、**Architect Pro / High** 及其他 Automations 模型，并完整支持多账号池、故障转移、1M 上下文临时文件溢出、按工作区自动隔离项目、压缩自动轮换线程与本地工具调用。

---

## 核心特性

- **双引擎路由（原生 Anthropic Messages 协议）**
  - **Saved Automations 引擎**：`claude-opus-5-6`、`claude-sonnet-5-6`、`claude-fable-5-2`、`claude-haiku-5-5`（以及可选开启的 GPT 6 / Gemini 4 / Grok 4.7 / DeepSeek V4 / GLM 5.4 / Kimi K3.1 / Amazon Ergo 等全部 Pascal Automations 模型）。
    - 自动管理 Saved Automations（60 次/小时/槽位），遇 `429` 自动轮换槽位（默认 5 槽）。
    - 上下文超过 32 KB 时自动通过临时 Pascal 项目文件传递完整对话（最高约 1M tokens），完成后自动删除临时文件。
    - 检测到 Pascal Stage-1 短路或 3D 场景助手拒答时自动升级重试（最多 2 次）。
  - **Architect Responses 引擎**：`claude-opus-5-6-architect-pro`、`claude-opus-5-6-architect-high`（以及 `architect-medium` / `architect-low`）。
    - 直连 `/api/v1/responses`，支持 `previous_response_id` 增量续传、实时流式输出、`turn_in_progress` 排队重试与 `turn_not_found` 自动回放。
- **多账号池安全隔离 & 按 Key 独立统计积分**：工作区、默认项目、Automation 槽位、Responses 线程缓存与**已用积分账本**均按 API Key 独立隔离持久化（存储在 Magpie 配置目录的 `pascal-credits-usage.json`，不写入明文密钥）。每个 Key 在 Magpie 用量卡片独立展示**今日已用 / 本月已用 / 累计已用积分**、可选预算进度条及一键**「重置此 Key 积分统计」**按钮。
- **持久化线程增量续传**：Architect Responses 模型（`claude-opus-5-6-architect-pro`、`claude-opus-5-6-architect-high` 等）将 `previous_response_id` 线程按工具集隔离并持久化到磁盘，剥离动态 `<system-reminder>` 对前缀哈希的干扰并固定同会话 `instructions`，多轮对话自动增量续传；同时在上游未返回真实缓存计数时上报 `magpie_cache_unknown: true`，避免拖低 Magpie 全局缓存命中率。
- **工作区隔离与自动轮换**：根据 Magpie 的 `X-Magpie-Work-Dir` 或系统提示中的工作目录自动查找/创建私有 Pascal 项目（`cc:<项目名>`）；检测到 `/compact` 或高 Token 新会话时自动轮换到 `-r2` / `-r3` 新线程。
- **本地工具协议桥接**：自动压缩注入客户端工具目录，将 JSON 决策（及 `<tool_call>` 回退格式）还原为标准 Anthropic `tool_use` 块。
- **内部辅助请求本地放行**：默认本地响应 Claude Code 的 Auto Mode 分类器、提示建议、话题分类、标题生成以及 Codex 输入框预测（`composer_predictions`）请求，节省 Pascal 积分并避免触发 `409 turn_in_progress` 并发锁冲突。
- **断连自动取消**：客户端取消请求时自动通知 Pascal 取消运行中的任务，避免后台继续扣费。

---

## 安装

### 方式一：通过 GitHub 直接安装（推荐）

```bash
magpie plugin add github:hanpiye/magpie-pascal
```

### 方式二：通过本地目录安装

```bash
magpie plugin add ./magpie-pascal
```

或在 Magpie 桌面端打开 **Plugins → Add a plugin**，直接输入 `github:hanpiye/magpie-pascal` 或选择本地 `magpie-pascal` 文件夹。

---

## 登录与测试

1. 前往 [`https://editor.pascal.app/settings`](https://editor.pascal.app/settings) 创建 Pascal API Key（形如 `sk_live_...`），确保账号下至少已有 1 个 Pascal 项目与可用积分。
2. 在 Magpie 中登录：

```bash
magpie plugin login pascal
magpie provider test pascal
```

提供两种登录方式：
- **Pascal API 密钥**：直接填入 `sk_live_...`，工作区与默认项目自动探测。
- **Pascal API 密钥（校验并指定工作区 / 项目）**：登录时立即校验 Key，并可手动指定 `workspaceId`、`projectId` 或自定义 `origin`。

登录完成后，即可在任意 Agent 中选择 `pascal/claude-opus-5-6`、`pascal/claude-opus-5-6-architect-pro` 等模型。

---

## 支持的模型

| 模型 ID | 显示名称 | 引擎 | 上下文 / 输出 |
| --- | --- | --- | --- |
| `pascal/claude-opus-5-6` | Claude Opus 5.6 (Pascal) | Saved Automations | 1M / 128K |
| `pascal/claude-opus-5-6-architect-pro` | Architect Pro / Opus 5.6 (Pascal Responses) | `/api/v1/responses` | 1M / 128K |
| `pascal/claude-opus-5-6-architect-high` | Architect High (Pascal Responses) | `/api/v1/responses` | 1M / 128K |
| `pascal/claude-sonnet-5-6` | Claude Sonnet 5.6 (Pascal) | Saved Automations | 1M / 128K |
| `pascal/claude-fable-5-2` | Claude Fable 5.2 (Pascal) | Saved Automations | 1M / 128K |
| `pascal/claude-haiku-5-5` | Claude Sonnet 5.6 Fast (Pascal) | Saved Automations (`low` effort) | 1M / 128K |

在 Magpie 的 **Providers → Pascal** 中开启 **「显示全部 Pascal 模型」**（`show_all_models`），还可额外列出：`architect-medium`、`architect-low`、`gpt-6-3-astra`、`gpt-6-2-astra`、`gpt-6-2-sol`、`gpt-6-sol`、`gpt-6-1-terra`、`gpt-6-luna`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-argon`、`gemini-helium`、`grok-4-7`、`amazon-ergo-1-0`、`glm-5-4`、`kimi-k3-1-pro`、`deepseek-v4-pro`、`deepseek-v4-1-flash`。

---

## 配置项

### Magpie 界面开关（Providers → Pascal）

| 开关 Key | 默认值 | 说明 |
| --- | --- | --- |
| `asset_overflow` | `true` | 超过 32 KB 时通过临时 Pascal 项目文件传递完整上下文（最高 ~1M tokens） |
| `auto_project_per_workspace` | `true` | 按工作区目录自动查找/创建 `cc:<项目名>` 隔离会话与并发锁 |
| `rotate_project_on_compact` | `true` | 检测到 `/compact` 或高 Token 新会话时自动轮换到 `-r2/-r3` |
| `intercept_auto_mode_classifier` | `true` | 本地处理 Claude Code Auto Mode 分类器与 Codex 输入框预测请求 |
| `show_all_models` | `false` | 显示全部 Pascal 支持的扩展模型 |

### 高级 JSON 参数（可选）

可通过 `magpie plugin options` 调整数值参数（同时兼容原 `pascal2cc` 环境变量）：

```bash
magpie plugin options magpie-pascal '{
  "maxCredits": 300,
  "creditBudget": null,
  "architectProMaxCredits": null,
  "maxDurationSec": 600,
  "maxSlots": 5,
  "maxContextChars": 2800000,
  "fullRecentToolTurns": 3,
  "autoProjectPrefix": "cc:",
  "rotateProjectTokens": 260000
}'
```

---

## 发布到 Magpie 插件发现页

根据 [Magpie 插件文档](https://usemagpie.ai/docs/plugins)，将本目录推送到公开 GitHub 仓库后，在仓库设置中为仓库添加 **`magpie-plugin`** Topic，Magpie 的 **Plugins → Discover → Unofficial, on GitHub** 会在数分钟内自动收录展示。

---

## 本地校验与测试

```bash
npm run check
npm test
```

## 致谢与许可

基于 [`pascal2cc`](https://github.com/xxzzddxzd/pascal2cc) 的 Pascal 桥接逻辑重构适配 Magpie 插件体系。基于 [MIT License](./LICENSE) 开源。
