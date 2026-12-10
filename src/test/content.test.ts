import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anthropicContent,
  bedrockContent,
  geminiParts,
  openAIContent,
  validateImages,
} from "../providers/content";
import type { ContentPart } from "../shared/types";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString(
  "base64",
);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]).toString("base64");
const webp = Buffer.from("RIFF\0\0\0\0WEBP", "latin1").toString("base64");

const image = (mediaType: "image/png" | "image/jpeg" | "image/webp") => ({
  mediaType,
  dataBase64: mediaType === "image/png" ? png : mediaType === "image/jpeg" ? jpeg : webp,
});

test("image validation checks magic bytes, count, and encoding", () => {
  assert.deepEqual(validateImages(undefined), []);
  assert.equal(validateImages([image("image/png")]).length, 1);
  assert.throws(
    () => validateImages([{ ...image("image/png"), mediaType: "image/jpeg" }]),
    /do not match/,
  );
  assert.throws(
    () => validateImages([{ ...image("image/png"), mediaType: "image/svg+xml" }]),
    /PNG, JPEG, or WebP/,
  );
  assert.throws(
    () => validateImages([{ ...image("image/png"), dataBase64: "not base64!" }]),
    /base64/,
  );
  assert.throws(
    () => validateImages(Array.from({ length: 5 }, () => image("image/webp"))),
    /up to 4/,
  );
  assert.throws(() => validateImages([{ ...image("image/png"), name: "bad\nname" }]), /name/);
  assert.equal(
    validateImages([{ ...image("image/png"), name: "screenshot.png" }])[0].name,
    "screenshot.png",
  );
});

test("each adapter serializes text and image parts in its own wire format", () => {
  const parts: ContentPart[] = [
    { type: "text", text: "What is wrong here?" },
    { type: "image", mediaType: "image/png", dataBase64: png },
  ];
  assert.deepEqual(openAIContent(parts), [
    { type: "text", text: "What is wrong here?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
  ]);
  assert.deepEqual(anthropicContent(parts), [
    { type: "text", text: "What is wrong here?" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
  ]);
  assert.deepEqual(geminiParts(parts), [
    { text: "What is wrong here?" },
    { inline_data: { mime_type: "image/png", data: png } },
  ]);
  assert.deepEqual(bedrockContent(parts), [
    { text: "What is wrong here?" },
    {
      image: {
        format: "png",
        source: { bytes: new Uint8Array(Buffer.from(png, "base64")) },
      },
    },
  ]);
  // Plain strings stay on the original string form.
  assert.equal(openAIContent("text"), "text");
  assert.equal(anthropicContent("text"), "text");
  assert.deepEqual(geminiParts("text"), [{ text: "text" }]);
});
