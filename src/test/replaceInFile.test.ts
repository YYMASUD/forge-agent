import assert from "node:assert/strict";
import { test } from "node:test";
import { applySearchReplace } from "../agent/tools/replaceInFile";

function block(search: string[], replace: string[]): string {
  return ["<<<<<<< SEARCH", ...search, "=======", ...replace, ">>>>>>> REPLACE"].join("\n");
}

test("out-of-order edits preserve mixed line endings and an unterminated last line", () => {
  const original = "head\none\r\ntwo\r\nmiddle🙂\ntail";
  const diff = [
    block(["tail"], ["last", "$&"]),
    block(["one", "two"], ["first", "second", "third"]),
  ].join("\n\n");
  assert.equal(
    applySearchReplace(original, diff),
    "head\nfirst\r\nsecond\r\nthird\r\nmiddle🙂\nlast\n$&",
  );
});

test("deleting a match differs from replacing it with an empty line", () => {
  const original = "first\r\nsecond\r\n";
  assert.equal(applySearchReplace(original, block(["first"], [])), "second\r\n");
  assert.equal(applySearchReplace(original, block(["first"], [""])), "\r\nsecond\r\n");
  assert.equal(applySearchReplace("only", block(["only"], [])), "");
});

test("matches require unique, exact whole lines in the original", () => {
  assert.throws(() => applySearchReplace(" abc\n", block(["abc"], [])), /not found/);
  assert.throws(() => applySearchReplace("x\nx\nx", block(["x", "x"], [])), /ambiguous/);
  assert.throws(
    () => applySearchReplace("a\nb\nc", [block(["b", "c"], []), block(["a", "b"], [])].join("\n")),
    /overlaps/,
  );
  assert.throws(
    () => applySearchReplace("old", [block(["old"], ["new"]), block(["new"], [])].join("\n")),
    /block 2 was not found/,
  );
});

test("a malformed block invalidates the entire diff", () => {
  for (const malformed of [
    block([], ["new"]),
    "<<<<<<< SEARCH\nold\n>>>>>>> REPLACE",
    "<<<<<<< SEARCH\nold\n=======\nnew",
    "unexpected trailing prose",
  ]) {
    assert.throws(
      () => applySearchReplace("old", block(["old"], ["first"]) + "\n" + malformed),
      /block 2/i,
    );
  }
});
