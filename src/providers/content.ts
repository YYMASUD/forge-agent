import type { ContentBlock } from "@aws-sdk/client-bedrock-runtime";
import {
  imageMediaTypes,
  maxImageBytes,
  maxImagesPerTask,
  maxTotalImageBytes,
  type ContentPart,
  type ImageAttachment,
  type ImageMediaType,
  type MessageContent,
} from "../shared/types";

export { maxImageBytes, maxImagesPerTask, maxTotalImageBytes };

const base64 = /^[A-Za-z0-9+/]+={0,2}$/u;
const names = /^[\w .()[\]-]{0,128}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMediaType(value: unknown): value is ImageMediaType {
  return imageMediaTypes.includes(value as ImageMediaType);
}

/** Identify the real image type from its signature instead of trusting a declared MIME type. */
export function sniffImageType(bytes: ArrayLike<number>): ImageMediaType | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

function decode(value: string): Buffer {
  if (!value || value.length > Math.ceil((maxImageBytes * 4) / 3) + 4 || !base64.test(value)) {
    throw new Error("Attachments must be base64-encoded PNG, JPEG, or WebP images.");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > maxImageBytes) {
    throw new Error("Each image must be no larger than 5 MB.");
  }
  return bytes;
}

export function validateImageAttachment(value: unknown): ImageAttachment {
  if (!isRecord(value)) {
    throw new Error("That image attachment is not valid.");
  }
  const { mediaType, dataBase64, name } = value;
  if (!isMediaType(mediaType) || typeof dataBase64 !== "string") {
    throw new Error("Attachments must be PNG, JPEG, or WebP images.");
  }
  const bytes = decode(dataBase64);
  if (sniffImageType(bytes) !== mediaType) {
    throw new Error("The image contents do not match the declared format.");
  }
  if (name !== undefined && (typeof name !== "string" || !names.test(name))) {
    throw new Error("That image name is not valid.");
  }
  return { mediaType, dataBase64, ...(name ? { name: name.trim() || undefined } : {}) };
}

/** Host-side gate: the webview is untrusted, so every task revalidates its attachments. */
export function validateImages(value: unknown): ImageAttachment[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > maxImagesPerTask) {
    throw new Error(`Attach up to ${maxImagesPerTask} images per task.`);
  }
  let total = 0;
  return value.map((item) => {
    const image = validateImageAttachment(item);
    total += Buffer.byteLength(image.dataBase64, "base64");
    if (total > maxTotalImageBytes) {
      throw new Error("Attached images are larger than the 10 MB total limit.");
    }
    return image;
  });
}

export function imageParts(images: ImageAttachment[]): ContentPart[] {
  return images.map(({ mediaType, dataBase64 }) => ({ type: "image", mediaType, dataBase64 }));
}

function parts(content: MessageContent): ContentPart[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : content;
}

/** OpenAI Chat Completions and compatible endpoints. */
export function openAIContent(content: MessageContent): unknown {
  if (typeof content === "string") {
    return content;
  }
  return parts(content).map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image_url",
          image_url: { url: `data:${part.mediaType};base64,${part.dataBase64}` },
        },
  );
}

/** Anthropic Messages: base64 image source blocks. */
export function anthropicContent(content: MessageContent): unknown {
  if (typeof content === "string") {
    return content;
  }
  return parts(content).map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image",
          source: { type: "base64", media_type: part.mediaType, data: part.dataBase64 },
        },
  );
}

/** Gemini generateContent parts. */
export function geminiParts(content: MessageContent): unknown[] {
  return parts(content).map((part) =>
    part.type === "text"
      ? { text: part.text }
      : { inline_data: { mime_type: part.mediaType, data: part.dataBase64 } },
  );
}

const bedrockFormats = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
} as const;

/** AWS Bedrock Converse content blocks. */
export function bedrockContent(content: MessageContent): ContentBlock[] {
  return parts(content).map((part): ContentBlock => {
    if (part.type === "text") {
      return { text: part.text };
    }
    return {
      image: {
        format: bedrockFormats[part.mediaType],
        source: { bytes: new Uint8Array(Buffer.from(part.dataBase64, "base64")) },
      },
    };
  });
}
