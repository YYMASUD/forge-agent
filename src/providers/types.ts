export interface Message {
  role: "user" | "assistant";
  content: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderConfig {
  provider: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface LLMProvider {
  stream(
    system: string,
    messages: Message[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: Usage }>;
}
