/** Markdown file history: what differs between two texts, and which deletions belong together (pure, unit-tested). */

export interface DiffLine {
  /** `gap`: unchanged lines left out (`text` is empty, `count` says how many). */
  kind: "same" | "added" | "removed" | "gap";
  text: string;
  count?: number;
}

/** Above this many line pairs the changed part is shown as one block instead of being compared line by line. */
const MAX_CELLS = 4_000_000;

/** What turns `from` into `to`, line by line. */
export function lineDiff(from: string, to: string): DiffLine[] {
  if (from === to) return [];
  const lines = (text: string) => (text === "" ? [] : text.split(/\r?\n/));
  const a = lines(from);
  const b = lines(to);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  const n = endA - start;
  const m = endB - start;
  let i = 0;
  let j = 0;
  if (n && m && n * m <= MAX_CELLS) {
    // Longest common subsequence: best[i][j] = common lines from a[start + i], b[start + j] on.
    const width = m + 1;
    const best = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        best[x * width + y] = a[start + x] === b[start + y] ? best[(x + 1) * width + y + 1] + 1 : Math.max(best[(x + 1) * width + y], best[x * width + y + 1]);
      }
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        out.push({ kind: "same", text: a[start + i++] });
        j++;
      } else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) out.push({ kind: "removed", text: a[start + i++] });
      else out.push({ kind: "added", text: b[start + j++] });
    }
  }
  while (i < n) out.push({ kind: "removed", text: a[start + i++] });
  while (j < m) out.push({ kind: "added", text: b[start + j++] });
  for (const text of a.slice(endA)) out.push({ kind: "same", text });
  return out;
}

/** Leaves out unchanged lines further than `context` from a change. */
export function foldDiff(diff: DiffLine[], context = 2): DiffLine[] {
  const near = new Set<number>();
  diff.forEach((line, i) => {
    if (line.kind !== "same") for (let k = i - context; k <= i + context; k++) near.add(k);
  });
  const out: DiffLine[] = [];
  diff.forEach((line, i) => {
    const last = out[out.length - 1];
    if (near.has(i)) out.push(line);
    else if (last?.kind === "gap") last.count!++;
    else out.push({ kind: "gap", text: "", count: 1 });
  });
  return out;
}

export interface DeletedFile {
  name: string;
  deletedAt: number;
}

/** One delete in the panel can be several requests (a file's languages, a folder in each language). */
const TOGETHER_MS = 5000;

/** Deleted files (latest first) grouped by the deletion they were part of. */
export function deletions<T extends DeletedFile>(files: T[]): T[][] {
  const groups: T[][] = [];
  for (const file of files) {
    const group = groups[groups.length - 1];
    if (group && group[group.length - 1].deletedAt - file.deletedAt <= TOGETHER_MS) group.push(file);
    else groups.push([file]);
  }
  return groups;
}
