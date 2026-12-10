import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCompletionMessages,
  maxCompletionChars,
  maxCompletionLines,
  sanitizeCompletion,
} from "../completions/prompt";

test("completion sanitizer keeps indentation and removes fences and commentary", () => {
  assert.equal(sanitizeCompletion("  return value;", ""), "  return value;");
  assert.equal(sanitizeCompletion("```ts\nconst x = 1;\n```", ""), "const x = 1;");
  assert.equal(sanitizeCompletion("Here is the completion:\nconst x = 1;", ""), "const x = 1;");
  assert.equal(sanitizeCompletion("\n\n", ""), "");
  assert.equal(sanitizeCompletion("", ""), "");
});

test("completion sanitizer drops text the document already contains after the cursor", () => {
  assert.equal(sanitizeCompletion("value = 41;\nreturn value;", "\nreturn value;"), "value = 41;");
  assert.equal(sanitizeCompletion("return value;", "return value;"), "");
});

test("completion sanitizer bounds lines and characters", () => {
  const many = Array.from({ length: 20 }, (_, i) => `line${i}`).join("\n");
  assert.equal(sanitizeCompletion(many, "").split("\n").length, maxCompletionLines);
  const long = "x".repeat(maxCompletionChars + 50);
  assert.equal(sanitizeCompletion(long, "").length, maxCompletionChars);
  assert.equal(sanitizeCompletion("a\r\nb\r\n", ""), "a\nb\n");
});

test("completion prompt is a bounded single-turn code request", () => {
  const prefix = `${"a".repeat(10_000)}const tail =`;
  const suffix = `${"b".repeat(5_000)}`;
  const request = buildCompletionMessages(prefix, suffix);
  assert.equal(request.messages.length, 1);
  assert.equal(request.messages[0].role, "user");
  const content = request.messages[0].content;
  assert.equal(typeof content, "string");
  assert.ok(typeof content === "string" && content.includes("<<<CURSOR>>>"));
  assert.ok(typeof content === "string" && content.length < 9_000);
  assert.match(request.system, /only the text that should be inserted/i);
});
