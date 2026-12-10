import type { MessageContent } from "../shared/types";
export type { ContentPart, ImageAttachment, ImageMediaType, MessageContent } from "../shared/types";

export interface Message {
  role: "user" | "assistant";
  content: MessageContent;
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
