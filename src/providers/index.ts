import { AnthropicProvider } from "./anthropic";
import { BedrockProvider } from "./bedrock";
import { GeminiProvider } from "./gemini";
import { OpenAICompatibleProvider } from "./openaiCompatible";
import { getPreset } from "./presets";
import type { LLMProvider, ProviderConfig } from "./types";

export function createProvider(config: ProviderConfig): LLMProvider {
  const provider = config.provider.trim().toLowerCase();
  const preset = getPreset(provider);
  if (!preset) {
    throw new Error("Select a supported Forge provider.");
  }

  const model = config.model.trim() || preset.defaultModel;
  const apiKey = config.apiKey.trim();
  const baseUrl = config.baseUrl?.trim() || preset.baseUrl;
  if (!model) {
    throw new Error(`Set a model for ${preset.label} in Forge settings.`);
  }
  if (preset.requiresApiKey && !apiKey) {
    throw new Error(`Set a ${preset.label} key with Forge: Set API Key.`);
  }
  if (!baseUrl && provider !== "bedrock") {
    throw new Error(`Set an API base URL for ${preset.label} in Forge settings.`);
  }

  const resolved = { provider, model, apiKey, baseUrl };
  switch (provider) {
    case "anthropic":
      return new AnthropicProvider(resolved);
    case "bedrock":
      return new BedrockProvider(resolved);
    case "gemini":
      return new GeminiProvider(resolved);
    default:
      return new OpenAICompatibleProvider(resolved);
  }
}
