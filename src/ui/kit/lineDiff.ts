// ui/kit/lineDiff.ts — 行级 diff 纯函数（无第三方依赖；内核用 `diff` 包，前端不引额外依赖）。
// 用途：DiffViewer 展示编辑前后差异 / 解析统一 diff 补丁文本（工具结果里的 ```diff 块）。

export type DiffLineType = "same" | "add" | "remove";

export interface DiffLine {
  type: DiffLineType;
  text: string;
  /** 旧文件行号（1 起；add 行无）。 */
  oldNo?: number;
  /** 新文件行号（1 起；remove 行无）。 */
  newNo?: number;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export interface LineDiffResult {
  lines: DiffLine[];
  stats: DiffStats;
}

/** 把文本切成行（去掉末尾单个换行；空串 → []）。 */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 超过该规模（m*n）退化为「整段删除 + 整段新增」，避免 LCS 表过大。 */
export const LCS_MAX_CELLS = 2_000_000;

/** 基于 LCS 的行级 diff（稳定、确定）。 */
export function diffLines(before: string, after: string): LineDiffResult {
  const a = splitLines(before);
  const b = splitLines(after);
  const n = a.length;
  const m = b.length;
  const lines: DiffLine[] = [];
  if (n === 0 && m === 0) return { lines, stats: { added: 0, removed: 0 } };

  if (n * m > LCS_MAX_CELLS) {
    a.forEach((text, i) => {
      lines.push({ type: "remove", text, oldNo: i + 1 });
    });
    b.forEach((text, j) => {
      lines.push({ type: "add", text, newNo: j + 1 });
    });
    return { lines, stats: { added: m, removed: n } };
  }

  // dp[i][j] = a[i..] 与 b[j..] 的 LCS 长度（Uint32Array 压平）。
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) dp[i * width + j] = (dp[(i + 1) * width + j + 1] ?? 0) + 1;
      else dp[i * width + j] = Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + j + 1] ?? 0);
    }
  }

  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: "same", text: a[i] ?? "", oldNo: i + 1, newNo: j + 1 });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + j + 1] ?? 0)) {
      // 删除先于新增输出：同一位置的替换呈现为 -old 后 +new。
      lines.push({ type: "remove", text: a[i] ?? "", oldNo: i + 1 });
      i += 1;
      removed += 1;
    } else {
      lines.push({ type: "add", text: b[j] ?? "", newNo: j + 1 });
      j += 1;
      added += 1;
    }
  }
  while (i < n) {
    lines.push({ type: "remove", text: a[i] ?? "", oldNo: i + 1 });
    i += 1;
    removed += 1;
  }
  while (j < m) {
    lines.push({ type: "add", text: b[j] ?? "", newNo: j + 1 });
    j += 1;
    added += 1;
  }
  return { lines, stats: { added, removed } };
}

/** 解析统一 diff 补丁文本（只取 +/-/空格 行；`---`/`+++`/`@@` 头与 `\ No newline` 忽略）。 */
export function parseUnifiedPatch(patch: string): LineDiffResult {
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.replace(/\r\n?/g, "\n").split("\n")) {
    if (raw.startsWith("diff ") || raw.startsWith("index ") || raw.startsWith("\\ No newline")) {
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      continue;
    }
    if (raw.startsWith("+")) {
      lines.push({ type: "add", text: raw.slice(1), newNo });
      newNo += 1;
      added += 1;
    } else if (raw.startsWith("-")) {
      lines.push({ type: "remove", text: raw.slice(1), oldNo });
      oldNo += 1;
      removed += 1;
    } else if (raw.startsWith(" ")) {
      lines.push({ type: "same", text: raw.slice(1), oldNo, newNo });
      oldNo += 1;
      newNo += 1;
    }
  }
  return { lines, stats: { added, removed } };
}

/** 同时接受补丁文本或 before/after 两段文本的统一入口。 */
export function buildDiff(input: {
  patch?: string;
  before?: string;
  after?: string;
}): LineDiffResult {
  if (input.patch !== undefined && input.patch !== "") return parseUnifiedPatch(input.patch);
  return diffLines(input.before ?? "", input.after ?? "");
}
