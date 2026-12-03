import { createHash } from "node:crypto";
import { getPreset } from "../providers/presets";

interface Route {
  provider: string;
  baseUrl: string;
}

function normalize(value: string): string {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("Invalid credential endpoint.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

export function credentialScope({ provider, baseUrl }: Route) {
  const preset = getPreset(provider);
  if (!preset) throw new Error("Unknown provider.");
  const fallback = preset.baseUrl
    ? normalize(preset.baseUrl)
    : provider === "bedrock"
      ? "AWS regional default"
      : undefined;
  const endpoint = baseUrl.trim() ? normalize(baseUrl.trim()) : fallback;
  if (!endpoint) throw new Error("Set a base URL before storing credentials.");
  const digest = createHash("sha256").update(endpoint).digest("hex");
  return {
    endpoint,
    key: `forge.apiKey.v2.${provider}.${digest}`,
    legacy: endpoint === fallback ? `forge.apiKey.${provider}` : undefined,
  };
}

export async function readApiKey(
  secrets: { get(key: string): PromiseLike<string | undefined> },
  route: Route,
): Promise<string> {
  const scope = credentialScope(route);
  const key = await secrets.get(scope.key);
  return key ?? (scope.legacy ? await secrets.get(scope.legacy) : undefined) ?? "";
}

export async function storeApiKey(
  secrets: { store(key: string, value: string): PromiseLike<void> },
  route: Route,
  key: string,
): Promise<void> {
  await secrets.store(credentialScope(route).key, key);
}
