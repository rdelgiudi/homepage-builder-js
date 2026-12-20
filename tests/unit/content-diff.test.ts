import { test } from "node:test";
import assert from "node:assert/strict";
import { deletions, foldDiff, lineDiff } from "@/components/admin/content-diff";

const show = (from: string, to: string) => lineDiff(from, to).map((l) => ({ same: " ", added: "+", removed: "-", gap: "~" })[l.kind] + l.text);

test("lineDiff shows what turns one text into the other", () => {
  assert.deepEqual(show("a", "a"), []);
  assert.deepEqual(show("a\nb\nc", "a\nx\nc"), [" a", "-b", "+x", " c"]);
  assert.deepEqual(show("a\nb\nc\nd", "b\nc\ne\nd"), ["-a", " b", " c", "+e", " d"]);
  assert.deepEqual(show("", "a\nb"), ["+a", "+b"]);
  assert.deepEqual(show("a", ""), ["-a"]);
  assert.deepEqual(show("a\na", "a"), [" a", "-a"]);
});

test("lineDiff stays correct when the texts are too long to compare line by line", () => {
  const a = Array.from({ length: 2500 }, (_, i) => `a${i}`);
  const b = Array.from({ length: 2500 }, (_, i) => `b${i}`);
  const diff = lineDiff(["top", ...a, "end"].join("\n"), ["top", ...b, "end"].join("\n"));
  assert.deepEqual(diff.filter((l) => l.kind !== "added").map((l) => l.text), ["top", ...a, "end"]);
  assert.deepEqual(diff.filter((l) => l.kind !== "removed").map((l) => l.text), ["top", ...b, "end"]);
});

test("foldDiff leaves out unchanged lines far from a change", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `l${i}`);
  const folded = foldDiff(lineDiff(lines.join("\n"), lines.map((l) => (l === "l5" ? "new" : l)).join("\n")), 1);
  assert.deepEqual(folded.map((l) => (l.kind === "gap" ? l.count : l.text)), [4, "l4", "l5", "new", "l6", 3]);
});

test("deletions groups files deleted in one go", () => {
  const f = (name: string, deletedAt: number) => ({ name, deletedAt });
  const groups = deletions([f("a.md", 100_000), f("it/a.md", 99_900), f("old.md", 50_000)]);
  assert.deepEqual(groups.map((g) => g.map((x) => x.name)), [["a.md", "it/a.md"], ["old.md"]]);
  assert.deepEqual(deletions([]), []);
});
