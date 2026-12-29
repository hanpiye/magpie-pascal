export const PROVIDER = "pascal";
export const PLUGIN_VERSION = "0.2.2";
export const DEFAULT_ORIGIN = "https://editor.pascal.app";
export const ANTHROPIC_NPM = "@ai-sdk/anthropic";

const STANDARD_EFFORT_VARIANTS = {
  low: {},
  medium: {},
  high: {},
  max: {},
};

const FAST_EFFORT_VARIANTS = {
  none: {},
  minimal: {},
  low: {},
  medium: {},
};

export const PRIMARY_MODELS = [
  {
    id: "claude-opus-5-6",
    name: "Claude Opus 5.6 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "1M · Auto",
  },
  {
    id: "claude-opus-5-6-architect-pro",
    name: "Architect Pro / Opus 5.6 (Pascal Responses)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: {},
    tag: "Pro · Delta",
  },
  {
    id: "claude-opus-5-6-architect-high",
    name: "Architect High (Pascal Responses)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: {},
    tag: "High · Delta",
  },
  {
    id: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "1M · Auto",
  },
  {
    id: "claude-fable-5-2",
    name: "Claude Fable 5.2 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "1M · Auto",
  },
  {
    id: "claude-haiku-5-5",
    name: "Claude Sonnet 5.6 Fast (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: FAST_EFFORT_VARIANTS,
    tag: "1M · Fast",
  },
];

export const EXTRA_MODELS = [
  {
    id: "architect-medium",
    name: "Architect Medium (Pascal Responses)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: {},
    tag: "Med · Delta",
  },
  {
    id: "architect-low",
    name: "Architect Low (Pascal Responses)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: {},
    tag: "Low · Delta",
  },
  {
    id: "gpt-6-3-astra",
    name: "GPT 6.3 Astra (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gpt-6-2-astra",
    name: "GPT 6.2 Astra (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gpt-6-2-sol",
    name: "GPT 6.2 Sol (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gpt-6-sol",
    name: "GPT 6 Sol (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gpt-6-1-terra",
    name: "GPT 6.1 Terra (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gpt-6-luna",
    name: "GPT 6 Luna (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "gemini-helium",
    name: "Gemini Helium (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "grok-4-7",
    name: "Grok 4.7 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "amazon-ergo-1-0",
    name: "Amazon Ergo 1.0 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "glm-5-4",
    name: "GLM 5.4 (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "kimi-k3-1-pro",
    name: "Kimi K3.1 Pro (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: STANDARD_EFFORT_VARIANTS,
    tag: "Auto",
  },
  {
    id: "deepseek-v4-1-flash",
    name: "DeepSeek V4.1 Flash (Pascal)",
    context: 1000000,
    output: 128000,
    reasoning: true,
    variants: FAST_EFFORT_VARIANTS,
    tag: "Auto",
  },
];

export const ALL_MODELS = [...PRIMARY_MODELS, ...EXTRA_MODELS];

export const ARCHITECT_MODEL_ALIASES = new Map([
  ["architect", "architect-medium"],
  ["architect-low", "architect-low"],
  ["architect-medium", "architect-medium"],
  ["architect-high", "architect-high"],
  ["architect-pro", "architect-pro"],
  ["pascal-architect", "architect-medium"],
  ["pascal-architect-low", "architect-low"],
  ["pascal-architect-medium", "architect-medium"],
  ["pascal-architect-high", "architect-high"],
  ["pascal-architect-pro", "architect-pro"],
  ["claude-opus-5-6-architect-low", "architect-low"],
  ["claude-opus-5-6-architect-medium", "architect-medium"],
  ["claude-opus-5-6-architect-high", "architect-high"],
  ["claude-opus-5-6-architect-pro", "architect-pro"],
]);

export const KNOWN_AUTOMATION_MODELS = new Set([
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-fable-5-2",
  "gpt-6-2-astra",
  "gpt-6-3-astra",
  "gpt-6-2-sol",
  "gpt-6-sol",
  "gpt-6-1-terra",
  "gpt-6-luna",
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-4-argon",
  "gemini-helium",
  "grok-4-7",
  "amazon-ergo-1-0",
  "glm-5-4",
  "kimi-k3-1-pro",
  "deepseek-v4-pro",
  "deepseek-v4-1-flash",
]);

export function configModel(m) {
  const variants = m.variants && Object.keys(m.variants).length > 0 ? m.variants : undefined;
  return {
    name: m.name,
    limit: { context: m.context, output: m.output },
    reasoning: Boolean(m.reasoning),
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    ...(variants ? { variants } : {}),
    ...(m.tag ? { tag: m.tag } : {}),
  };
}

export function runtimeModel(m, apiUrl) {
  const variants = m.variants && Object.keys(m.variants).length > 0 ? m.variants : {};
  return {
    id: m.id,
    providerID: PROVIDER,
    name: m.name,
    api: { id: m.id, url: apiUrl, npm: ANTHROPIC_NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context, output: m.output },
    capabilities: {
      temperature: true,
      reasoning: Boolean(m.reasoning),
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
    },
    variants,
    ...(m.tag ? { tag: m.tag } : {}),
  };
}

export function resolveEffort(body, defaultEffort, effortHeader = "") {
  const raw = String(
    effortHeader || body?.output_config?.effort || body?.reasoning?.effort || "",
  )
    .trim()
    .toLowerCase();
  if (raw === "max" || raw === "xhigh") return "xhigh";
  if (raw === "high") return "high";
  if (raw === "medium") return "medium";
  if (raw === "low") return "low";
  if (raw === "minimal") return "minimal";
  if (raw === "none") return "none";

  if (body?.thinking?.type === "disabled") return "low";
  if (body?.thinking?.type === "enabled") return "high";
  return defaultEffort;
}

export function resolveTargetEngine(requestedModel, body, effortHeader = "") {
  const clean = String(requestedModel || "claude-opus-5-6")
    .trim()
    .toLowerCase()
    .replace(/^pascal\//i, "")
    .replace(/\[1m\]$/i, "")
    .replace(/@\d+[km]$/i, "")
    .trim();

  if (ARCHITECT_MODEL_ALIASES.has(clean)) {
    return { mode: "architect", modelId: ARCHITECT_MODEL_ALIASES.get(clean) };
  }
  if (KNOWN_AUTOMATION_MODELS.has(clean)) {
    return { mode: "automation", modelId: clean, effort: resolveEffort(body, "medium", effortHeader) };
  }
  if (clean.includes("fable")) {
    return { mode: "automation", modelId: "claude-fable-5-2", effort: resolveEffort(body, "medium", effortHeader) };
  }
  if (clean.includes("opus")) {
    return { mode: "automation", modelId: "claude-opus-5-6", effort: resolveEffort(body, "medium", effortHeader) };
  }
  if (clean.includes("haiku")) {
    return { mode: "automation", modelId: "claude-sonnet-5-6", effort: resolveEffort(body, "low", effortHeader) };
  }
  if (clean.includes("sonnet")) {
    return { mode: "automation", modelId: "claude-sonnet-5-6", effort: resolveEffort(body, "medium", effortHeader) };
  }
  return { mode: "automation", modelId: "claude-opus-5-6", effort: resolveEffort(body, "medium", effortHeader) };
}
