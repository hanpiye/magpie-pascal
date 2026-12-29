import path from "node:path";
import { formatCredits, formatTokens, PascalCreditLedger } from "./src/credit-ledger.mjs";
import { createPascalFetch } from "./src/handler.mjs";
import {
  ALL_MODELS,
  ANTHROPIC_NPM,
  ARCHITECT_MODEL_ALIASES,
  configModel,
  DEFAULT_ORIGIN,
  EXTRA_MODELS,
  KNOWN_AUTOMATION_MODELS,
  PRIMARY_MODELS,
  PROVIDER,
  resolveEffort,
  resolveTargetEngine,
  runtimeModel,
} from "./src/models.mjs";
import {
  cancelPascalResponse,
  cancelPascalRun,
  createPascalProject,
  deletePascalContextAsset,
  extractWorkspaceIdFromScene,
  listPascalScenes,
  parseMcpRpcPayload,
  PascalRuntimeState,
  uploadPascalContextAsset,
} from "./src/pascal-client.mjs";
import {
  buildAnthropicUsage,
  buildAssetOverflowEvent,
  buildEventObject,
  buildFullContextBundle,
  buildResponsesInputSlice,
  buildResponsesInstructions,
  buildTrustedInstructions,
  cleanMessageText,
  compactReadLineNumbers,
  detectInternalHousekeeping,
  extractCreditsFromOutcome,
  extractPascalUsage,
  extractStableMessageText,
  extractWorkspaceProjectInfo,
  findLatestGenerationScene,
  isCompactedContinuation,
  isCompactionSummaryRequest,
  isConnectivityProbe,
  looksLikePascalCannedGreeting,
  looksLikePascalSceneRefusal,
  parseAgentOutput,
  parseProjectGeneration,
  sha256,
  sliceToJsonBytes,
  summarizeClientTools,
  tryParseJsonDecision,
} from "./src/protocol.mjs";

const KEYS_URL = "https://editor.pascal.app/settings";

function normalizeOrigin(raw, fallback = DEFAULT_ORIGIN) {
  const s = String(raw || "").trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return fallback;
    return u.origin;
  } catch {
    return fallback;
  }
}

function parseBoolOption(optVal, envVal, fallback) {
  if (typeof optVal === "boolean") return optVal;
  if (typeof optVal === "string") {
    const v = optVal.trim().toLowerCase();
    if (v === "1" || v === "true" || v === "yes") return true;
    if (v === "0" || v === "false" || v === "no") return false;
  }
  if (typeof envVal === "string" && envVal.trim() !== "") {
    const v = envVal.trim().toLowerCase();
    if (v === "0" || v === "false" || v === "no") return false;
    if (v === "1" || v === "true" || v === "yes") return true;
  }
  return fallback;
}

function parseNumberOption(optVal, envVal, fallback, min = 0) {
  const candidate = optVal !== undefined && optVal !== null && optVal !== "" ? optVal : envVal;
  if (candidate === undefined || candidate === null || candidate === "") return fallback;
  const n = Number(candidate);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}

function parseOptionalPositiveNumber(optVal, envVal) {
  const candidate = optVal !== undefined && optVal !== null && optVal !== "" ? optVal : envVal;
  if (candidate === undefined || candidate === null || candidate === "") return null;
  const n = Number(candidate);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function createLogger(client) {
  return (level, message, extra) => {
    const text = extra ? `${message} ${JSON.stringify(extra)}` : message;
    if (typeof client?.app?.log === "function") {
      void Promise.resolve(
        client.app.log({
          body: {
            service: "pascal",
            level: level === "warn" ? "warn" : level === "error" ? "error" : "info",
            message: text,
          },
        }),
      ).catch(() => {});
    }
  };
}

export async function PascalAuthPlugin(input = {}, pluginOptions = {}) {
  const { client, magpie } = input || {};
  const opts = pluginOptions && typeof pluginOptions === "object" ? pluginOptions : {};
  const upstreamFetch = typeof opts._fetch === "function" ? opts._fetch : globalThis.fetch;
  const env = process.env || {};

  const defaults = {
    origin: normalizeOrigin(opts.origin ?? env.PASCAL_API_ORIGIN, DEFAULT_ORIGIN),
    workspaceId: String(opts.workspaceId ?? env.PASCAL_WORKSPACE_ID ?? "").trim(),
    projectId: String(opts.projectId ?? env.PASCAL_PROJECT_ID ?? "").trim(),
    maxCredits: parseNumberOption(opts.maxCredits, env.PASCAL_MAX_CREDITS, 300, 1),
    creditBudget: parseOptionalPositiveNumber(opts.creditBudget, env.PASCAL_CREDIT_BUDGET),
    architectProMaxCredits: parseOptionalPositiveNumber(
      opts.architectProMaxCredits,
      env.PASCAL_ARCHITECT_PRO_MAX_CREDITS,
    ),
    maxDurationSec: parseNumberOption(opts.maxDurationSec, env.PASCAL_MAX_DURATION_SEC, 600, 60),
    maxSlots: parseNumberOption(opts.maxSlots, env.PASCAL_MAX_SLOTS, 5, 1),
    enableAssetOverflow: parseBoolOption(opts.enableAssetOverflow, env.PASCAL_ENABLE_ASSET_OVERFLOW, true),
    maxContextChars: parseNumberOption(opts.maxContextChars, env.PASCAL_MAX_CONTEXT_CHARS, 2800000, 32000),
    fullRecentToolTurns: parseNumberOption(opts.fullRecentToolTurns, env.PASCAL_FULL_RECENT_TOOL_TURNS, 3, 1),
    autoProjectPerWorkspace: parseBoolOption(
      opts.autoProjectPerWorkspace,
      env.PASCAL_AUTO_PROJECT_PER_WORKSPACE,
      true,
    ),
    autoProjectPrefix: String(opts.autoProjectPrefix ?? env.PASCAL_AUTO_PROJECT_PREFIX ?? "cc:").trim() || "cc:",
    rotateProjectOnCompact: parseBoolOption(
      opts.rotateProjectOnCompact,
      env.PASCAL_ROTATE_PROJECT_ON_COMPACT,
      true,
    ),
    rotateProjectTokens: parseNumberOption(opts.rotateProjectTokens, env.PASCAL_ROTATE_PROJECT_TOKENS, 260000, 0),
    interceptAutoModeClassifier: parseBoolOption(
      opts.interceptAutoModeClassifier,
      env.INTERCEPT_AUTO_MODE_CLASSIFIER,
      true,
    ),
    showAllModels: parseBoolOption(opts.showAllModels, env.PASCAL_SHOW_ALL_MODELS, false),
    pollIntervalMs: parseNumberOption(opts.pollIntervalMs, undefined, 700, 1),
    pingIntervalMs: parseNumberOption(opts.pingIntervalMs, undefined, 3000, 1),
    busyRetryMs: parseNumberOption(opts.busyRetryMs, undefined, 3000, 1),
    transient5xxMs: parseNumberOption(opts.transient5xxMs, undefined, 2500, 1),
    inProgressPollMs: parseNumberOption(opts.inProgressPollMs, undefined, 1200, 1),
  };

  const readSwitch = (key, fallback) => {
    if (typeof magpie?.option === "function") {
      return magpie.option(PROVIDER, key) === true;
    }
    return fallback;
  };

  const getSettings = (auth) => {
    const md = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
    return {
      origin: normalizeOrigin(md.origin, defaults.origin),
      workspaceId: String(md.workspaceId || defaults.workspaceId || "").trim(),
      projectId: String(md.projectId || defaults.projectId || "").trim(),
      maxCredits: defaults.maxCredits,
      architectProMaxCredits: defaults.architectProMaxCredits,
      maxDurationSec: defaults.maxDurationSec,
      maxSlots: defaults.maxSlots,
      enableAssetOverflow: readSwitch("asset_overflow", defaults.enableAssetOverflow),
      maxContextChars: defaults.maxContextChars,
      fullRecentToolTurns: defaults.fullRecentToolTurns,
      autoProjectPerWorkspace: readSwitch("auto_project_per_workspace", defaults.autoProjectPerWorkspace),
      autoProjectPrefix: defaults.autoProjectPrefix,
      rotateProjectOnCompact: readSwitch("rotate_project_on_compact", defaults.rotateProjectOnCompact),
      rotateProjectTokens: defaults.rotateProjectTokens,
      interceptAutoModeClassifier: readSwitch(
        "intercept_auto_mode_classifier",
        defaults.interceptAutoModeClassifier,
      ),
      pollIntervalMs: defaults.pollIntervalMs,
      pingIntervalMs: defaults.pingIntervalMs,
      busyRetryMs: defaults.busyRetryMs,
      transient5xxMs: defaults.transient5xxMs,
      inProgressPollMs: defaults.inProgressPollMs,
    };
  };

  const log = createLogger(client);
  const ledgerPath =
    typeof opts.ledgerPath === "string"
      ? opts.ledgerPath
      : typeof input?.directory === "string" && input.directory.trim()
        ? path.join(input.directory.trim(), "pascal-credits-usage.json")
        : "";
  const ledger = new PascalCreditLedger(ledgerPath, log);
  const state = new PascalRuntimeState(log, ledger);

  async function authorizeCustomApiKey(inputs, { signal } = {}) {
    const key = String(inputs?.apiKey || "").trim();
    if (!key) {
      return { type: "failed", error: "Pascal API key is required." };
    }
    const explicitOrigin = String(inputs?.origin || "").trim();
    const origin = normalizeOrigin(explicitOrigin, defaults.origin);
    const explicitWorkspaceId = String(inputs?.workspaceId || "").trim();
    const explicitProjectId = String(inputs?.projectId || "").trim();

    try {
      const scenes = await listPascalScenes(origin, key, signal, upstreamFetch);
      const first = scenes[0];
      const matched = explicitProjectId
        ? scenes.find((s) => (s.id || s.projectId) === explicitProjectId) || first
        : first;
      const resolvedWorkspaceId = explicitWorkspaceId || extractWorkspaceIdFromScene(matched);
      const resolvedProjectId = explicitProjectId || matched?.id || matched?.projectId || "";

      if (!resolvedWorkspaceId || !resolvedProjectId) {
        return {
          type: "failed",
          error: "No Pascal project found. Create a project at https://editor.pascal.app first, or specify Workspace ID & Project ID.",
        };
      }

      const autoResp = await upstreamFetch(
        `${origin}/api/workspace/automations?workspaceId=${encodeURIComponent(resolvedWorkspaceId)}`,
        { headers: { Authorization: `Bearer ${key}` }, signal },
      );
      if (!autoResp.ok) {
        const text = await autoResp.text().catch(() => "");
        return {
          type: "failed",
          error: `Pascal rejected automations access (HTTP ${autoResp.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
        };
      }

      const explicitBudget = parseOptionalPositiveNumber(inputs?.creditBudget, undefined);
      const metadata = {
        email: resolvedWorkspaceId,
        ...(explicitWorkspaceId ? { workspaceId: explicitWorkspaceId } : {}),
        ...(explicitProjectId ? { projectId: explicitProjectId } : {}),
        ...(explicitOrigin ? { origin } : {}),
        ...(explicitBudget ? { creditBudget: explicitBudget } : {}),
      };
      return { type: "success", key, metadata };
    } catch (err) {
      return {
        type: "failed",
        error: err?.message || "Failed to verify Pascal API key.",
      };
    }
  }

  return {
    async config(cfg) {
      cfg.provider ??= {};
      const was = cfg.provider[PROVIDER] ?? {};
      const baseModels = defaults.showAllModels ? ALL_MODELS : PRIMARY_MODELS;
      cfg.provider[PROVIDER] = {
        name: "Pascal",
        npm: ANTHROPIC_NPM,
        api: `${defaults.origin}/v1`,
        website: DEFAULT_ORIGIN,
        keysUrl: KEYS_URL,
        ...was,
        models: {
          ...Object.fromEntries(baseModels.map((m) => [m.id, configModel(m)])),
          ...(was.models ?? {}),
        },
      };
    },

    auth: {
      provider: PROVIDER,
      keysUrl: KEYS_URL,
      maxConcurrency: 4,
      options: [
        {
          key: "asset_overflow",
          label: "1M context asset overflow",
          description:
            "Upload context as a temporary Pascal project file when it exceeds 32 KB (supports up to ~1M tokens).",
          default: defaults.enableAssetOverflow,
          labels: { zh: "1M 上下文临时文件溢出" },
          descriptions: {
            zh: "上下文超过 32 KB 时自动通过临时 Pascal 项目文件传递完整对话（最高支持约 1M tokens）。",
          },
        },
        {
          key: "auto_project_per_workspace",
          label: "Isolate Pascal project per workspace",
          description:
            "Automatically find or create a private Pascal project (cc:<name>) per working directory to isolate threads and concurrency locks.",
          default: defaults.autoProjectPerWorkspace,
          labels: { zh: "按工作区自动隔离 Pascal 项目" },
          descriptions: {
            zh: "按当前工作区目录自动查找/创建私有 Pascal 项目（cc:项目名），隔离不同项目的会话与并发锁。",
          },
        },
        {
          key: "rotate_project_on_compact",
          label: "Auto-rotate project on compact / long thread",
          description:
            "Rotate to a fresh Pascal project generation (-r2, -r3…) on /compact or when a new session opens above the token threshold.",
          default: defaults.rotateProjectOnCompact,
          labels: { zh: "压缩或高 Token 时自动轮换新项目" },
          descriptions: {
            zh: "检测到 /compact 或高 token 项目开启新会话时，自动轮换到 -r2/-r3 新线程。",
          },
        },
        {
          key: "intercept_auto_mode_classifier",
          label: "Handle classifiers & prompt predictions locally",
          description:
            "Answer Claude Code Auto Mode classifiers and Codex composer predictions locally without spending Pascal runs, tokens, or triggering 409 lock collisions.",
          default: defaults.interceptAutoModeClassifier,
          labels: { zh: "本地处理分类器与提示词预测" },
          descriptions: {
            zh: "在本地直接处理 Claude Code Auto Mode 安全分类器与 Codex 输入框预测请求，避免消耗 Pascal 积分及引发 409 并发锁冲突。",
          },
        },
        {
          key: "show_all_models",
          label: "Show all Pascal models",
          description:
            "Also list Architect Low/Medium and GPT, Gemini, Grok, DeepSeek, GLM, Kimi, and Amazon models supported by Pascal Automations.",
          default: defaults.showAllModels,
          filtersModels: true,
          labels: { zh: "显示全部 Pascal 模型" },
          descriptions: {
            zh: "同时列出 Architect Low/Medium 以及 Pascal Automations 支持的 GPT、Gemini、Grok、DeepSeek、GLM、Kimi 等模型。",
          },
        },
      ],
      methods: [
        {
          type: "api",
          label: "Pascal API key",
          labels: { zh: "Pascal API 密钥" },
          placeholder: "sk_live_…",
        },
        {
          type: "api",
          label: "Pascal API key (verify & custom workspace / project)",
          labels: { zh: "Pascal API 密钥（校验并指定工作区 / 项目）" },
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "Pascal API key",
              messages: { zh: "Pascal API 密钥" },
              placeholder: "sk_live_…",
              validate: (v) => (String(v ?? "").trim() ? undefined : "Enter your Pascal API key (sk_live_…)"),
            },
            {
              type: "text",
              key: "workspaceId",
              message: "Workspace ID (optional, auto-detected if blank)",
              messages: { zh: "工作区 ID（可选，留空自动探测）" },
              placeholder: "personal:… or organization:…",
              required: false,
            },
            {
              type: "text",
              key: "projectId",
              message: "Default Project ID (optional, auto-detected if blank)",
              messages: { zh: "默认项目 ID（可选，留空自动探测）" },
              placeholder: "project_…",
              required: false,
            },
            {
              type: "text",
              key: "creditBudget",
              message: "Credit budget for this key (optional, e.g. 1000)",
              messages: { zh: "此 Key 积分预算上限（可选，如 1000，填写后显示剩余进度条）" },
              placeholder: "1000",
              required: false,
              validate: (v) => {
                const s = String(v ?? "").trim();
                if (!s) return undefined;
                const n = Number(s);
                return Number.isFinite(n) && n > 0 ? undefined : "Enter a positive number";
              },
            },
            {
              type: "text",
              key: "origin",
              message: "Pascal API origin (optional)",
              messages: { zh: "Pascal 服务地址（可选，默认 https://editor.pascal.app）" },
              placeholder: DEFAULT_ORIGIN,
              required: false,
              validate: (v) => {
                const s = String(v ?? "").trim();
                if (!s) return undefined;
                try {
                  const u = new URL(s);
                  return u.protocol === "https:" || u.protocol === "http:" ? undefined : "Enter an http(s) URL";
                } catch {
                  return "Enter a valid URL";
                }
              },
            },
          ],
          authorize: authorizeCustomApiKey,
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== "api" || !auth.key) return {};
        const settings = getSettings(auth);
        return {
          baseURL: `${settings.origin}/v1`,
          apiKey: "pascal",
          fetch: createPascalFetch({
            getAuth,
            state,
            getSettings,
            upstreamFetch,
          }),
        };
      },

      async usage(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== "api" || !auth.key) {
          return { error: "Not signed in", signIn: "kept" };
        }
        const settings = getSettings(auth);
        const origin = settings.origin;
        const apiKey = auth.key.trim();
        const apiKeyHash = sha256(apiKey);
        const acct = ledger.getAccount(apiKeyHash);
        const budget = parseOptionalPositiveNumber(auth?.metadata?.creditBudget, defaults.creditBudget);
        const signal = AbortSignal.timeout(10000);

        const buildCreditWindows = () => {
          const wins = [];
          if (budget && budget > 0) {
            const remaining = Math.max(0, budget - acct.totalCredits);
            wins.push({
              name: "Credit budget",
              amount: Number(acct.totalCredits.toFixed(2)),
              limit: budget,
              unit: "credits",
              display: `${formatCredits(acct.totalCredits)} / ${formatCredits(budget)} credits (${formatCredits(remaining)} left)`,
            });
          }
          wins.push({
            name: "Today spent",
            display: `${formatCredits(acct.todayCredits)} credits · ${acct.todayRuns} run${acct.todayRuns === 1 ? "" : "s"}`,
            aside: true,
          });
          wins.push({
            name: "Month spent",
            display: `${formatCredits(acct.monthCredits)} credits`,
            aside: true,
          });
          const cachePart =
            acct.totalInputTokens > 0 && acct.totalCachedTokens > 0
              ? ` · cache ${((acct.totalCachedTokens / acct.totalInputTokens) * 100).toFixed(1)}%`
              : "";
          wins.push({
            name: "Total spent",
            display: `${formatCredits(acct.totalCredits)} credits · ${acct.totalRuns} run${acct.totalRuns === 1 ? "" : "s"}${cachePart}`,
            aside: true,
          });
          if (acct.unmeteredRuns > 0) {
            const tokenPart =
              acct.unmeteredInputTokens > 0 || acct.unmeteredOutputTokens > 0
                ? ` · ${formatTokens(acct.unmeteredInputTokens)} in / ${formatTokens(acct.unmeteredOutputTokens)} out`
                : "";
            wins.push({
              name: "Responses (unmetered)",
              display: `${acct.unmeteredRuns} turn${acct.unmeteredRuns === 1 ? "" : "s"}${tokenPart}`,
              aside: true,
            });
          }
          return wins;
        };

        const actions = magpie?.cardActions
          ? [
              {
                id: "reset-credits",
                label: "Reset credit counter",
                labels: { zh: "重置此 Key 积分统计" },
                confirm: "Reset the local spent-credits counter for this Pascal API key?",
                confirms: { zh: "确认清空当前 Pascal API Key 的本地已用积分统计？" },
              },
            ]
          : undefined;

        const balanceLabel =
          budget && budget > 0
            ? `${formatCredits(Math.max(0, budget - acct.totalCredits))} cr left`
            : `${formatCredits(acct.totalCredits)} cr used`;

        try {
          const scenes = await listPascalScenes(origin, apiKey, signal, upstreamFetch);
          const first = scenes[0];
          const workspaceId = settings.workspaceId || acct.workspaceId || extractWorkspaceIdFromScene(first);
          let slotCount = 0;

          if (workspaceId) {
            const autoResp = await upstreamFetch(
              `${origin}/api/workspace/automations?workspaceId=${encodeURIComponent(workspaceId)}`,
              { headers: { Authorization: `Bearer ${apiKey}` }, signal },
            );
            if (autoResp.status === 401) {
              return {
                plan: "Pascal API",
                ...(workspaceId ? { user: workspaceId } : {}),
                balance: balanceLabel,
                error: "Pascal API key rejected (HTTP 401)",
                signIn: "expired",
                windows: buildCreditWindows(),
                ...(actions ? { actions } : {}),
              };
            }
            if (autoResp.ok) {
              const autoData = await autoResp.json().catch(() => null);
              const automations = Array.isArray(autoData?.automations) ? autoData.automations : [];
              slotCount = automations.filter((a) =>
                String(a?.specification?.name || "").startsWith("pascal2cc:"),
              ).length;
            }
          }

          return {
            plan: "Pascal API",
            ...(workspaceId ? { user: workspaceId } : {}),
            balance: balanceLabel,
            signIn: "renewed",
            windows: [
              ...buildCreditWindows(),
              {
                name: "Workspace",
                display: `${scenes.length} project${scenes.length === 1 ? "" : "s"} · ${slotCount} active slot${slotCount === 1 ? "" : "s"} (max ${settings.maxSlots}×60 runs/hr)`,
                aside: true,
              },
            ],
            ...(actions ? { actions } : {}),
          };
        } catch (err) {
          const expired = err?.httpStatus === 401;
          return {
            plan: "Pascal API",
            ...(acct.workspaceId ? { user: acct.workspaceId } : {}),
            balance: balanceLabel,
            error: err?.message || "Unable to reach Pascal API",
            signIn: expired ? "expired" : "kept",
            windows: buildCreditWindows(),
            ...(actions ? { actions } : {}),
          };
        }
      },

      async action(getAuth, _provider, { id } = {}) {
        const auth = await getAuth();
        if (auth?.type !== "api" || !auth.key) {
          throw new Error("Not signed in");
        }
        if (id === "reset-credits") {
          const key = auth.key.trim();
          ledger.resetAccount(sha256(key), key.length >= 4 ? `…${key.slice(-4)}` : "");
          return {
            message: "Reset credit counter for this API key",
            messages: { zh: "已重置当前 API Key 的积分统计" },
          };
        }
        throw new Error(`Unknown action: ${id}`);
      },
    },

    provider: {
      id: PROVIDER,
      async models(_provider, { auth } = {}) {
        const showAll = readSwitch("show_all_models", defaults.showAllModels);
        const apiUrl = `${getSettings(auth).origin}/v1`;
        const list = showAll ? ALL_MODELS : PRIMARY_MODELS;
        return Object.fromEntries(list.map((m) => [m.id, runtimeModel(m, apiUrl)]));
      },
    },

    "chat.headers": async (reqInput, output) => {
      if (reqInput?.model?.providerID === PROVIDER && reqInput?.sessionID) {
        output.headers["x-pascal-session"] = reqInput.sessionID;
      }
    },
  };
}

export const _internal = {
  PROVIDER,
  DEFAULT_ORIGIN,
  ANTHROPIC_NPM,
  PRIMARY_MODELS,
  EXTRA_MODELS,
  ALL_MODELS,
  ARCHITECT_MODEL_ALIASES,
  KNOWN_AUTOMATION_MODELS,
  configModel,
  runtimeModel,
  resolveEffort,
  resolveTargetEngine,
  PascalRuntimeState,
  PascalCreditLedger,
  formatCredits,
  formatTokens,
  createPascalFetch,
  listPascalScenes,
  createPascalProject,
  extractWorkspaceIdFromScene,
  parseMcpRpcPayload,
  uploadPascalContextAsset,
  deletePascalContextAsset,
  cancelPascalRun,
  cancelPascalResponse,
  buildAnthropicUsage,
  buildAssetOverflowEvent,
  buildEventObject,
  buildFullContextBundle,
  buildResponsesInputSlice,
  buildResponsesInstructions,
  buildTrustedInstructions,
  cleanMessageText,
  compactReadLineNumbers,
  detectInternalHousekeeping,
  extractCreditsFromOutcome,
  extractPascalUsage,
  extractStableMessageText,
  extractWorkspaceProjectInfo,
  findLatestGenerationScene,
  isCompactedContinuation,
  isCompactionSummaryRequest,
  isConnectivityProbe,
  looksLikePascalCannedGreeting,
  looksLikePascalSceneRefusal,
  parseAgentOutput,
  parseProjectGeneration,
  sha256,
  sliceToJsonBytes,
  summarizeClientTools,
  tryParseJsonDecision,
};
