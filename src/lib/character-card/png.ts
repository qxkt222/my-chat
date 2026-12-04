// lib/character-card/png.ts — PNG 角色卡解析(尾部魔数 / tEXt 回退)

import { parseCharacterJson } from "./json";
import { MAGIC_V2, MAGIC_V3 } from "./shared";

/**
 * base64 → bytes（T-119 性能）。
 * `Uint8Array.from(atob(s), c => c.charCodeAt(0))` 对 5MB 实测约 880ms
 * （每个字符一次回调）；纯 for 循环约 22ms，差 40 倍。
 */
export function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 从 PNG 二进制(base64)解析角色卡:
 * 返回 { json, avatarBase64 } —— avatarBase64 为魔数前的原始 PNG(可作头像),
 * 无魔数时回退扫 tEXt 块(keyword="chara"),此时以整张图作头像。
 *
 * 兼容真实世界卡(酒馆/Chub 等导出):
 *  - **多段卡**:现代卡同时嵌 chara_card_v2 段 + chara_card_v3 段(V2 前 V3 后)。
 *    逐段尝试解析,取第一个合法 JSON 段(通常取到 V3 段)。
 *  - **JSON 内部自带 "spec":"chara_card_v2" 字符串**会误命中魔数——
 *    以 IEND 块之后的偏移为头像边界,尾串内逐候选试错跳过误命中。
 */
export function parseCharacterPng(
  base64: string
): { json: string; avatarBase64: string | null } | null {
  try {
    const bytes = base64ToBytes(base64);

    // ── T-119:按 PNG 块结构定位 IEND,而不是全文扫魔数 ─────────────
    // 现代酒馆卡的魔数紧跟在 IEND(含 CRC)之后。直接走块头跳到 IEND
    // 是 O(块数) 的偏移计算,图像数据一个字节都不用解码/复制;
    // 旧实现对每个魔数命中都 `slice(余下全部字节)` + decode + parse,
    // 5MB/200 命中 ≈ 3.3s、50MB 可冻结 webview。
    const pngEnd = findPngEnd(bytes);
    if (pngEnd >= 0) {
      const tail = decodeBytesFrom(bytes, pngEnd);
      const json = tryParseCardTail(tail);
      if (json) return { json, avatarBase64: avatarBefore(base64, bytes, pngEnd) };
      // T-120:尾部有魔数但所有分段都解析失败时**不能直接 return null** ——
      // 继续走下面的 tEXt 回退(裸 JSON 的 V2/V3 卡常只存在 tEXt 里)。
      if (tail.includes(MAGIC_V2) || tail.includes(MAGIC_V3)) {
        console.warn("[character-card] PNG 尾部魔数段解析失败，尝试 tEXt 回退");
      }
    } else {
      // 非标准 PNG(或没有合法块结构):保留全文扫描兜底,但**限制候选数**,
      // 且只 decode 一次,不再对每个命中复制剩余字节。
      const v2Bytes = new TextEncoder().encode(MAGIC_V2);
      const v3Bytes = new TextEncoder().encode(MAGIC_V3);
      const hits = findAllMagic(bytes, v2Bytes, v3Bytes, MAX_MAGIC_HITS);
      const firstHit = hits[0];
      if (firstHit) {
        const tail = decodeBytesFrom(bytes, firstHit.pos);
        const json = tryParseCardTail(tail);
        if (json) return { json, avatarBase64: avatarBefore(base64, bytes, firstHit.pos) };
      }
    }

    // 2) 回退:tEXt 块 keyword="chara"(老式卡,JSON 常 base64 编码存于此;
    //    同一 keyword 可能有多块,逐个尝试)
    for (const chunk of extractAllTextChunks(bytes, "chara")) {
      const decoded = tryDecodeJson(chunk);
      if (decoded && parseCharacterJson(decoded)) {
        // 整张 PNG 本身就是角色头像(卡图 + 内嵌 JSON);无尾部魔数时
        // 没有"魔数前纯图像区"概念,直接以整张图作头像。
        return { json: decoded, avatarBase64: base64FromBytes(bytes) };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/** 非标准文件全文扫描时的魔数候选上限(T-119:防止每个命中都尝试解析) */
const MAX_MAGIC_HITS = 64;
/** 同一尾串里最多尝试解析的魔数候选数(多段卡 + JSON 内部 spec 误命中足够) */
const MAX_TAIL_PARSE_ATTEMPTS = 8;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 校验 PNG 签名并沿块头走到 IEND,返回 IEND 之后(含 CRC)的偏移;非法返回 -1 */
function findPngEnd(bytes: Uint8Array): number {
  if (bytes.length < 8) return -1;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return -1;
  }
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = readU32(bytes, offset);
    const dataEnd = offset + 8 + len;
    // 长度越界 = 坏块结构(不信任文件头);交给全文扫描兜底
    if (dataEnd + 4 > bytes.length) return -1;
    if (chunkTypeEquals(bytes, offset + 4, "IEND")) return dataEnd + 4;
    offset = dataEnd + 4;
  }
  return -1;
}

function chunkTypeEquals(bytes: Uint8Array, offset: number, type: string): boolean {
  if (offset + 4 > bytes.length) return false;
  for (let i = 0; i < 4; i++) {
    if (bytes[offset + i] !== type.charCodeAt(i)) return false;
  }
  return true;
}

/** 从 offset 到文件尾解码一次(只复制一次,不再逐命中复制) */
function decodeBytesFrom(bytes: Uint8Array, offset: number): string {
  return new TextDecoder().decode(bytes.subarray(offset));
}

/**
 * 在尾部文本中按出现顺序尝试魔数后的 JSON,直到解析出合法角色卡。
 * 多段卡(V2 魔数+JSON+V3 魔数+JSON)与 JSON 内部 "spec":"chara_card_v2"
 * 误命中都靠「逐个候选试错」排除。
 */
function tryParseCardTail(tail: string): string | null {
  let from = 0;
  for (let attempt = 0; attempt < MAX_TAIL_PARSE_ATTEMPTS; attempt++) {
    const a = tail.indexOf(MAGIC_V2, from);
    const b = tail.indexOf(MAGIC_V3, from);
    let pos = -1;
    let len = 0;
    if (a >= 0 && (b < 0 || a < b)) {
      pos = a;
      len = MAGIC_V2.length;
    } else if (b >= 0) {
      pos = b;
      len = MAGIC_V3.length;
    }
    if (pos < 0) return null;
    const json = tail.slice(pos + len).trim();
    if (json && parseCharacterJson(json)) return json;
    from = pos + len;
  }
  return null;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * 魔数之前的原始图像区作头像;不足一个 PNG 签名时视为无头像。
 *
 * 性能(同属 T-119):头像就是输入 base64 的前 `boundary` 字节,直接对原
 * base64 串做前缀切片(按 3 字节 / 4 字符对齐,末尾 1-2 字节单独编码)
 * 即可,不必把 5MB 字节重新编码(实测重编码约 400-800ms)。含空白字符的
 * 非标准 base64 才回退到完整重编码,保证正确性。
 */
function avatarBefore(base64: string, bytes: Uint8Array, boundary: number): string | null {
  if (boundary <= 8) return null;
  if (/\s/.test(base64)) return base64FromBytes(bytes.subarray(0, boundary));
  const full = Math.floor(boundary / 3) * 3;
  const chars = (full / 3) * 4;
  // 理论上 chars ≤ base64.length;防御坏输入
  if (chars > base64.length) return base64FromBytes(bytes.subarray(0, boundary));
  let out = base64.slice(0, chars);
  const rem = boundary - full;
  if (rem === 0) return out;
  const a = bytes[full] ?? 0;
  const b = bytes[full + 1] ?? 0;
  out += B64_ALPHABET[a >> 2];
  if (rem === 1) {
    // 只剩 1 字节:第 2 个字符后直接补 "=="
    out += `${B64_ALPHABET[(a & 3) << 4]}==`;
  } else {
    out += B64_ALPHABET[((a & 3) << 4) | (b >> 4)];
    out += `${B64_ALPHABET[(b & 15) << 2]}=`;
  }
  return out;
}

/**
 * tEXt 块内容兼容两种存法:直接 JSON / base64 编码的 JSON(老式酒馆卡常见)。
 * 返回能解析的原始 JSON 字符串,否则 null。
 */
function tryDecodeJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    /* 非直接 JSON */
  }
  try {
    const bytes = base64ToBytes(trimmed);
    const decoded = new TextDecoder().decode(bytes);
    JSON.parse(decoded);
    return decoded;
  } catch {
    return null;
  }
}

/**
 * 收集魔数命中位置(升序,最多 limit 个),含 JSON 内部的误命中(靠试错排除)。
 * T-119:limit 防止病态文件(图像数据里塞满 ASCII 魔数)产生海量候选;
 * 只记偏移,不复制字节。
 */
function findAllMagic(
  bytes: Uint8Array,
  v2: Uint8Array,
  v3: Uint8Array,
  limit: number
): { pos: number; len: number }[] {
  const out: { pos: number; len: number }[] = [];
  // 单次线性扫描:旧实现每轮分别 find(v2) / find(v3),某个魔数不存在时
  // 后者会把剩余字节整段重扫一遍 → 命中数 × 文件大小。
  const maxLen = Math.max(v2.length, v3.length);
  for (let i = 0; i + 1 < bytes.length && out.length < limit; i++) {
    if (bytes[i] !== v2[0] && bytes[i] !== v3[0]) continue;
    if (matchesAt(bytes, i, v2)) {
      out.push({ pos: i, len: v2.length });
      i += v2.length - 1;
    } else if (matchesAt(bytes, i, v3)) {
      out.push({ pos: i, len: v3.length });
      i += v3.length - 1;
    }
    // 保险:i 过于接近尾部时 loops cond 会自然结束
    if (i + maxLen > bytes.length) break;
  }
  return out;
}

/** bytes[offset..] 是否以 needle 开头(逐字节比较,不复制) */
function matchesAt(bytes: Uint8Array, offset: number, needle: Uint8Array): boolean {
  if (offset + needle.length > bytes.length) return false;
  for (let j = 0; j < needle.length; j++) {
    if (bytes[offset + j] !== needle[j]) return false;
  }
  return true;
}

/** 从 PNG 字节中提取所有指定 keyword 的 tEXt 块文本(可能多块) */
function extractAllTextChunks(bytes: Uint8Array, keyword: string): string[] {
  const out: string[] = [];
  // PNG 结构:8 字节签名 + (4 长度 + 4 类型 + 数据 + 4 CRC)*
  let offset = 8;
  const decoder = new TextDecoder();
  while (offset + 12 <= bytes.length) {
    const len = readU32(bytes, offset);
    const type = decoder.decode(bytes.slice(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > bytes.length) break;
    if (type === "tEXt") {
      const data = bytes.slice(dataStart, dataEnd);
      const nullIdx = data.indexOf(0);
      if (nullIdx > 0) {
        const key = decoder.decode(data.slice(0, nullIdx));
        if (key === keyword) {
          out.push(decoder.decode(data.slice(nullIdx + 1)).trim());
        }
      }
    }
    offset = dataEnd + 4; // 跳过 CRC
    if (type === "IEND") break;
  }
  return out;
}

function readU32(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

export function base64FromBytes(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
