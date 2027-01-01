// plugins/semver.ts — SemVer 解析/比较 + npm 风格版本区间（mychat plugin v3 的 engines 门）。
// 与内核 @mychat/kernel-plugins/src/pure.ts 的 SemVer 规则逐条对齐：
//   · 版本：`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`；
//   · 区间：`>= <= > < = ^ ~` 比较符、空格 AND、`||` OR、`*`/`x`；
//   · `^`：major>0 → <major+1；否则 minor>0 → <minor+1；否则 <patch+1；`~` → <minor+1。

export const APP_VERSION = "0.6.0";

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const TOKEN_RE = /^(>=|<=|>|<|=|\^|~)?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function parseSemver(input: unknown): ParsedSemver | null {
  if (typeof input !== "string") return null;
  const m = SEMVER_RE.exec(input.trim());
  if (m === null) return null;
  const pre = m[4] === undefined ? [] : m[4].split(".");
  if (pre.some((part) => part === "")) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: pre };
}

export function isValidSemver(input: unknown): input is string {
  return typeof input === "string" && parseSemver(input) !== null;
}

function numeric(x: string): boolean {
  return /^\d+$/.test(x);
}

function compareParsed(a: ParsedSemver, b: ParsedSemver): number {
  for (const field of ["major", "minor", "patch"] as const) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1;
  if (bp.length === 0) return -1;
  const n = Math.min(ap.length, bp.length);
  for (let i = 0; i < n; i += 1) {
    const x = ap[i] ?? "";
    const y = bp[i] ?? "";
    if (x === y) continue;
    const xn = numeric(x);
    const yn = numeric(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  if (ap.length === bp.length) return 0;
  return ap.length < bp.length ? -1 : 1;
}

/** SemVer 优先级比较：-1 / 0 / 1；不可解析的版本排在可解析的之前。 */
export function compareVersions(a: unknown, b: unknown): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa === null && pb === null) return 0;
  if (pa === null) return -1;
  if (pb === null) return 1;
  return compareParsed(pa, pb);
}

export function isValidRange(range: unknown): range is string {
  if (typeof range !== "string" || range.trim() === "") return false;
  const groups = range.split("||");
  return groups.every((group) => {
    const tokens = group.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    return tokens.every((tok) => tok === "*" || tok === "x" || tok === "X" || TOKEN_RE.test(tok));
  });
}

function matchesComparator(v: ParsedSemver, tok: string): boolean {
  if (tok === "*" || tok === "x" || tok === "X") return true;
  const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(tok);
  if (m === null) return false;
  const op = m[1] ?? "=";
  const target = parseSemver(m[2]);
  if (target === null) return false;
  const c = compareParsed(v, target);
  switch (op) {
    case ">=":
      return c >= 0;
    case "<=":
      return c <= 0;
    case ">":
      return c > 0;
    case "<":
      return c < 0;
    case "=":
      return c === 0;
    case "^": {
      if (c < 0) return false;
      let upper: ParsedSemver;
      if (target.major > 0) upper = { major: target.major + 1, minor: 0, patch: 0, prerelease: [] };
      else if (target.minor > 0)
        upper = { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] };
      else upper = { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] };
      return compareParsed(v, upper) < 0;
    }
    case "~": {
      if (c < 0) return false;
      const upper: ParsedSemver = {
        major: target.major,
        minor: target.minor + 1,
        patch: 0,
        prerelease: [],
      };
      return compareParsed(v, upper) < 0;
    }
    default:
      return false;
  }
}

/** `version` 是否满足 npm 风格区间（比较符、`^`、`~`、`||`、`*`）。 */
export function satisfiesRange(version: unknown, range: unknown): boolean {
  const v = parseSemver(version);
  if (v === null || typeof range !== "string") return false;
  return range.split("||").some((group) => {
    const tokens = group.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    return tokens.every((tok) => matchesComparator(v, tok));
  });
}

export type EngineCheck =
  { ok: true } | { ok: false; code: "INVALID_MANIFEST" | "ENGINE_UNSATISFIED"; message: string };

/** engines.mychat 是否为合法区间且被应用版本满足（与内核 checkEngines 同口径）。 */
export function checkMychatEngine(range: unknown, appVersion: string = APP_VERSION): EngineCheck {
  if (typeof range !== "string" || range.trim() === "") {
    return {
      ok: false,
      code: "INVALID_MANIFEST",
      message: 'engines.mychat 必填（例：">=0.6.0 <0.7.0"）',
    };
  }
  if (!isValidRange(range)) {
    return {
      ok: false,
      code: "INVALID_MANIFEST",
      message: `engines.mychat 不是合法的版本区间：${JSON.stringify(range)}`,
    };
  }
  if (!satisfiesRange(appVersion, range)) {
    return {
      ok: false,
      code: "ENGINE_UNSATISFIED",
      message: `插件要求 my-chat ${range}，当前应用版本 ${appVersion}，不满足`,
    };
  }
  return { ok: true };
}
