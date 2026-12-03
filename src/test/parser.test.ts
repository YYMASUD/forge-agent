import assert from "node:assert/strict";
import { test } from "node:test";
import { parseToolResponse, ToolResponseError, ToolResponseParser } from "../agent/parser";

const known = (name: string) => name === "write_to_file";

test("spaced comparisons remain prose, but malformed spaced tool tags are rejected", () => {
  const prose = "Continue if x < y and z > w.";
  assert.deepEqual(parseToolResponse(prose, known), { prose });
  assert.deepEqual(parseToolResponse(prose + "<write_to_file/>", known), {
    prose,
    tool: { name: "write_to_file", params: {} },
  });
  for (const tag of [
    "< write_to_file>",
    "< bogus/>",
    "< /other>",
    "< bogus><write_to_file/>",
    '< bogus step="1"><write_to_file/>',
  ]) {
    assert.throws(() => parseToolResponse(tag, known), ToolResponseError);
  }
});

test("every chunk boundary preserves prose and withholds XML until finish", () => {
  const prose = "2 < 3; 3 <= 4.\n";
  const response =
    prose +
    "<write_to_file><path>a&amp;b</path><content><![CDATA[<raw> &amp;]]>&#x1F642;&#10;</content><empty/></write_to_file>";
  for (let split = 0; split <= response.length; split++) {
    const parser = new ToolResponseParser(known);
    const visible = parser.push(response.slice(0, split));
    assert.ok(prose.startsWith(visible));
    assert.equal(visible + parser.push("") + parser.push(response.slice(split)), prose);
    assert.deepEqual(parser.finish(), {
      prose,
      tool: {
        name: "write_to_file",
        params: { path: "a&b", content: "<raw> &amp;🙂\n", empty: "" },
      },
    });
  }
});

test("final text can complete but never revise a streamed prefix", () => {
  const parser = new ToolResponseParser(known);
  assert.equal(parser.push("Ready.<"), "Ready.");
  assert.deepEqual(parser.finish("Ready.<write_to_file/>"), {
    prose: "Ready.",
    tool: { name: "write_to_file", params: {} },
  });
  const mismatch = new ToolResponseParser(known);
  mismatch.push("One");
  assert.throws(() => mismatch.finish("Two<write_to_file/>"), /did not match/);
  for (const done of [parser, mismatch]) {
    assert.throws(() => done.push(""), /finalized/);
    assert.throws(() => done.finish(), /finalized/);
  }
});

test("malformed, unknown, fenced and non-terminal calls never produce a tool", () => {
  for (const response of [
    "<other/>",
    "```xml\n<write_to_file/>",
    "<write_to_file/><write_to_file/>",
    "<write_to_file/> done",
    "<write_to_file><a/><a/></write_to_file>",
    "<write_to_file><a></b></write_to_file>",
    "<write_to_file><a><b/></a></write_to_file>",
    "<write_to_file><a>&#xD800;</a></write_to_file>",
    "<write_to_file><a>&missing;</a></write_to_file>",
    "<write_to_file><a><![CDATA[unterminated</a></write_to_file>",
  ]) {
    assert.throws(() => parseToolResponse(response, known), ToolResponseError, response);
  }
});

test("exceeding the cumulative stream limit also invalidates the buffered response", () => {
  const parser = new ToolResponseParser(known);
  const full = "x".repeat(256 * 1024);
  assert.equal(parser.push(full), full);
  assert.throws(() => parser.push("x"), /size limit/);
  assert.throws(() => parser.finish(), /size limit/);
});
