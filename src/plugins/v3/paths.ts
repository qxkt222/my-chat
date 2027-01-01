// plugins/v3/paths.ts — 相对路径安全判定（与内核 kernel-plugins pure.ts::isSafeRelativePath 同规则）。

/** 正向相对路径：无盘符、无前导/尾部斜杠、无 `.`/`..` 段、无反斜杠/控制字符、单段 ≤120、总长 ≤240。 */
export function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > 240) return false;
  if (p.startsWith("/") || p.endsWith("/")) return false;
  if (/^[A-Za-z]:/.test(p) || p.includes("\\") || /[\u0000-\u001f\u007f]/.test(p)) return false;
  const parts = p.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== ".." && part.length <= 120);
}
