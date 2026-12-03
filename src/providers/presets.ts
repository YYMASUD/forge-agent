export type ProviderId =
  | "anthropic"
  | "openai"
  | "gemini"
  | "openrouter"
  | "deepseek"
  | "groq"
  | "mistral"
  | "xai"
  | "bedrock"
  | "ollama"
  | "lmstudio"
  | "together"
  | "azure"
  | "custom";

export interface ProviderPreset {
  label: string;
  baseUrl?: string;
  /** Empty when the user must supply a model or deployment ID. */
  defaultModel: string;
  /** Suggested model IDs, not an allowlist. */
  models: readonly string[];
  /** Estimated standard, uncached text rates in USD per million tokens. */
  prices?: Readonly<Record<string, { input: number; output: number }>>;
  requiresApiKey: boolean;
}

// Estimates exclude promotions and use short-context rates where pricing is tiered.
export const PRESETS: Readonly<Record<ProviderId, ProviderPreset>> = {
  anthropic: {
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-5-5",
    models: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"],
    prices: {
      "claude-sonnet-5-5": { input: 2, output: 10 },
      "claude-haiku-5-5": { input: 0.1, output: 0.5 },
      "claude-opus-5-5": { input: 4, output: 20 },
    },
    requiresApiKey: true,
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.4-mini",
    models: ["gpt-5.4-mini", "gpt-6.2-sol", "gpt-6-luna"],
    prices: {
      "gpt-5.4-mini": { input: 0.75, output: 4.5 },
      "gpt-6.2-sol": { input: 2, output: 10 },
      "gpt-6-luna": { input: 0.1, output: 0.5 },
    },
    requiresApiKey: true,
  },
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-3.5-flash-lite",
    models: ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
    prices: {
      "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
      "gemini-3.8-flash": { input: 1.5, output: 7.5 },
    },
    requiresApiKey: true,
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-5.5",
    models: ["anthropic/claude-sonnet-5.5", "google/gemini-3.5-flash-lite"],
    prices: {
      "anthropic/claude-sonnet-5.5": { input: 2, output: 10 },
      "google/gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
    },
    requiresApiKey: true,
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    // Use the published peak rates; off-peak requests cost less.
    prices: {
      "deepseek-flash": { input: 0.3, output: 1.2 },
      "deepseek-v4-pro": { input: 1.32, output: 3.96 },
    },
    requiresApiKey: true,
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "openai/gpt-oss-120b",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    prices: {
      "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
      "openai/gpt-oss-20b": { input: 0.17, output: 0.36 },
    },
    requiresApiKey: true,
  },
  mistral: {
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-4-0",
    models: ["mistral-large-4-0", "mistral-small-4-0"],
    prices: {
      "mistral-large-4-0": { input: 0.7, output: 2.1 },
      "mistral-small-4-0": { input: 0.15, output: 0.6 },
    },
    requiresApiKey: true,
  },
  xai: {
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4.7",
    models: ["grok-4.7", "grok-4.3"],
    prices: {
      "grok-4.7": { input: 2, output: 6 },
      "grok-4.3": { input: 1.25, output: 2.5 },
    },
    requiresApiKey: true,
  },
  bedrock: {
    label: "AWS Bedrock",
    // The AWS SDK resolves the regional endpoint and credentials.
    defaultModel: "global.anthropic.claude-sonnet-5",
    models: ["global.anthropic.claude-sonnet-5", "amazon.nova-lite-v1:0"],
    requiresApiKey: false,
  },
  ollama: {
    label: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5-coder:7b",
    models: ["qwen2.5-coder:7b", "qwen3.5:4b"],
    prices: {
      "qwen2.5-coder:7b": { input: 0, output: 0 },
      "qwen3.5:4b": { input: 0, output: 0 },
    },
    requiresApiKey: false,
  },
  lmstudio: {
    label: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    defaultModel: "qwen/qwen2.5-coder-7b",
    models: ["qwen/qwen2.5-coder-7b", "qwen/qwen3.5-4b"],
    prices: {
      "qwen/qwen2.5-coder-7b": { input: 0, output: 0 },
      "qwen/qwen3.5-4b": { input: 0, output: 0 },
    },
    requiresApiKey: false,
  },
  together: {
    label: "Together AI",
    baseUrl: "https://api.together.ai/v1",
    defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash",
    models: ["deepseek-ai/DeepSeek-V4.1-Flash", "Qwen/Qwen3.5-9B"],
    prices: {
      "deepseek-ai/DeepSeek-V4.1-Flash": { input: 0.3, output: 1.2 },
      "Qwen/Qwen3.5-9B": { input: 0.17, output: 0.25 },
    },
    requiresApiKey: true,
  },
  azure: {
    label: "Azure OpenAI",
    defaultModel: "",
    models: [],
    requiresApiKey: true,
  },
  custom: {
    label: "Custom OpenAI-compatible API",
    defaultModel: "",
    models: [],
    requiresApiKey: false,
  },
};

export function getPreset(id: string): ProviderPreset | undefined {
  return Object.hasOwn(PRESETS, id) ? PRESETS[id as ProviderId] : undefined;
}
