// lib/zip.ts — 零依赖 zip 读写（STORE / DEFLATE，异步）
//
// 用途：`.mychat-game` 单文件包导入（阶段 4b）与阶段 6 的插件包复用。
// - 写：zipFiles 生成标准 zip（UTF-8 文件名 flag bit 11、无 data descriptor、
//   本地头写全尺寸），默认 STORE；opts.deflate 时用 CompressionStream("deflate-raw")。
// - 读：unzip 按 EOCD → 中央目录 → 本地文件头顺序读取；压缩条目用
//   DecompressionStream("deflate-raw") 解压；以中央目录尺寸为准（兼容 data descriptor），
//   解压后校验 CRC32 与声明尺寸；拒绝加密、未知压缩方式、ZIP64、路径逃逸与超限。
// - CRC32 自实现（多项式 0xEDB88320）。
//
// 安全口径（unzip 层就拒绝，调用方无需再防）：
//   - 条目名含 `..` 段、以 `/` 或 `\` 开头、含反斜杠、带盘符（`C:`）→ 抛错
//   - 条目数 / 单文件 / 总解压大小超过 limits → 抛错（默认 200 / 2MB / 5MB）

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface UnzipLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

// ── CRC32 ────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** 标准 CRC32（IEEE 802.3，多项式 0xEDB88320）。返回无符号 32 位整数。 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0;
    const entry = CRC_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = (entry ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ── 字节工具 ─────────────────────────────────────────────

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function u16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

class ByteWriter {
  private chunks: Uint8Array[] = [];
  private length = 0;

  get offset(): number {
    return this.length;
  }

  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  u16(value: number): void {
    this.push(new Uint8Array([value & 0xff, (value >>> 8) & 0xff]));
  }

  u32(value: number): void {
    const v = value >>> 0;
    this.push(new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]));
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.length);
    let pos = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    return out;
  }
}

// ── deflate-raw（CompressionStream / DecompressionStream） ──

type ByteStream = {
  writable: WritableStream;
  readable: ReadableStream;
};

async function transformBytes(
  data: Uint8Array,
  stream: ByteStream,
  maxBytes?: number
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writeDone = (async (): Promise<void> => {
    await writer.write(data);
    await writer.close();
  })();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = value as Uint8Array;
        chunks.push(chunk);
        total += chunk.length;
        if (maxBytes !== undefined && total > maxBytes) {
          // 超限立即停止读取并释放流，避免压缩炸弹在检查前耗尽内存
          await reader.cancel().catch(() => undefined);
          throw new Error(`压缩数据超过大小上限（最多 ${maxBytes} 字节）`);
        }
      }
    }
    await writeDone;
  } catch (err) {
    // 避免未处理的 rejection；把原始错误抛给调用方
    writeDone.catch(() => undefined);
    throw err;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") {
    throw new Error("当前环境不支持 deflate 压缩");
  }
  return transformBytes(data, new CompressionStream("deflate-raw"));
}

async function inflateRaw(data: Uint8Array, maxBytes?: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前环境不支持 deflate 解压");
  }
  return transformBytes(data, new DecompressionStream("deflate-raw"), maxBytes);
}

// ── 写 zip ───────────────────────────────────────────────

function normalizeEntryName(name: string): string {
  let normalized = name.replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

/** 打包为 zip 字节。默认 STORE；opts.deflate 为真时逐条 DEFLATE。 */
export async function zipFiles(
  files: ZipEntryInput[],
  opts?: { deflate?: boolean }
): Promise<Uint8Array> {
  const useDeflate = opts?.deflate === true;
  const out = new ByteWriter();
  const central = new ByteWriter();

  for (const file of files) {
    const name = normalizeEntryName(file.name);
    if (!name) throw new Error("zip 条目名不能为空");
    const nameBytes = textEncoder.encode(name);
    const data = file.data;
    const crc = crc32(data);
    const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE;
    const payload = useDeflate ? await deflateRaw(data) : data;
    if (payload.length > U32_MAX || data.length > U32_MAX || nameBytes.length > U16_MAX) {
      throw new Error(`zip 条目过大：${name}`);
    }
    const localOffset = out.offset;

    // 本地文件头（30 字节 + 名字）
    out.u32(SIG_LOCAL);
    out.u16(20); // version needed
    out.u16(FLAG_UTF8);
    out.u16(method);
    out.u16(0); // mod time
    out.u16(0); // mod date
    out.u32(crc);
    out.u32(payload.length);
    out.u32(data.length);
    out.u16(nameBytes.length);
    out.u16(0); // extra len
    out.push(nameBytes);
    out.push(payload);

    // 中央目录条目（46 字节 + 名字）
    central.u32(SIG_CENTRAL);
    central.u16(20); // version made by
    central.u16(20); // version needed
    central.u16(FLAG_UTF8);
    central.u16(method);
    central.u16(0); // mod time
    central.u16(0); // mod date
    central.u32(crc);
    central.u32(payload.length);
    central.u32(data.length);
    central.u16(nameBytes.length);
    central.u16(0); // extra len
    central.u16(0); // comment len
    central.u16(0); // disk number start
    central.u16(0); // internal attrs
    central.u32(0); // external attrs
    central.u32(localOffset);
    central.push(nameBytes);
  }

  if (files.length > U16_MAX) throw new Error("zip 条目数过多");
  const centralOffset = out.offset;
  const centralBytes = central.finish();
  out.push(centralBytes);

  // EOCD（22 字节，无注释）
  out.u32(SIG_EOCD);
  out.u16(0); // this disk
  out.u16(0); // cd start disk
  out.u16(files.length);
  out.u16(files.length);
  out.u32(centralBytes.length);
  out.u32(centralOffset);
  out.u16(0); // comment len

  return out.finish();
}

// ── 读 zip ───────────────────────────────────────────────

function findEocd(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.length - 22 - 0xffff);
  for (let pos = bytes.length - 22; pos >= minOffset; pos--) {
    if (u32(bytes, pos) === SIG_EOCD) return pos;
  }
  return -1;
}

function validateEntryName(name: string): void {
  if (!name) throw new Error("zip 条目名为空");
  if (name.includes("\\")) throw new Error(`zip 条目名非法（含反斜杠）：${name}`);
  if (name.startsWith("/")) throw new Error(`zip 条目名非法（绝对路径）：${name}`);
  if (/^[A-Za-z]:/.test(name)) throw new Error(`zip 条目名非法（盘符路径）：${name}`);
  const segments = name.split("/");
  if (segments.includes("..")) throw new Error(`zip 条目名非法（路径逃逸）：${name}`);
}

function decodeEntryName(bytes: Uint8Array, flags: number): string {
  if ((flags & FLAG_UTF8) !== 0) return textDecoder.decode(bytes);
  // 回退 latin1（老 zip 工具未设 UTF-8 flag）
  return decodeLatin1(bytes);
}

interface CentralEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * 解压 zip 字节为 `文件名 → 内容`。
 * 任何损坏、校验失败、路径逃逸、超限、加密、ZIP64、未知压缩方式都会抛错（中文消息）。
 */
export async function unzip(
  bytes: Uint8Array,
  limits?: UnzipLimits
): Promise<Map<string, Uint8Array>> {
  const maxFiles = limits?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = limits?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  if (bytes.length < 22) throw new Error("不是有效的 zip 文件（缺少 EOCD）");
  const eocd = findEocd(bytes);
  if (eocd < 0) throw new Error("不是有效的 zip 文件（缺少 EOCD）");

  const totalEntries = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdOffset = u32(bytes, eocd + 16);
  if (totalEntries === U16_MAX || cdSize === U32_MAX || cdOffset === U32_MAX) {
    throw new Error("不支持 ZIP64 压缩包");
  }
  if (totalEntries > maxFiles) {
    throw new Error(`压缩包条目数超过上限（最多 ${maxFiles} 个）`);
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error("zip 中央目录损坏（越界）");
  }

  // 解析中央目录
  const entries: CentralEntry[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdEnd || u32(bytes, pos) !== SIG_CENTRAL) {
      throw new Error("zip 中央目录损坏");
    }
    const flags = u16(bytes, pos + 8);
    const method = u16(bytes, pos + 10);
    const crc = u32(bytes, pos + 16);
    const compressedSize = u32(bytes, pos + 20);
    const uncompressedSize = u32(bytes, pos + 24);
    const nameLen = u16(bytes, pos + 28);
    const extraLen = u16(bytes, pos + 30);
    const commentLen = u16(bytes, pos + 32);
    const localHeaderOffset = u32(bytes, pos + 42);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) {
      throw new Error("zip 中央目录损坏（条目越界）");
    }
    const name = decodeEntryName(bytes.subarray(nameStart, nameEnd), flags);
    validateEntryName(name);
    if ((flags & FLAG_ENCRYPTED) !== 0) {
      throw new Error(`不支持加密的 zip 条目：${name}`);
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new Error(`不支持的压缩方式 ${method}：${name}`);
    }
    if (
      compressedSize === U32_MAX ||
      uncompressedSize === U32_MAX ||
      localHeaderOffset === U32_MAX
    ) {
      throw new Error("不支持 ZIP64 压缩包");
    }
    if (uncompressedSize > maxFileBytes) {
      throw new Error(`压缩包内文件过大（超过 ${maxFileBytes} 字节）：${name}`);
    }
    entries.push({ name, method, crc, compressedSize, uncompressedSize, localHeaderOffset });
    pos = nameEnd + extraLen + commentLen;
  }

  // 读取本地文件头并解压
  const result = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const entry of entries) {
    const { name } = entry;
    const offset = entry.localHeaderOffset;
    if (offset + 30 > bytes.length || u32(bytes, offset) !== SIG_LOCAL) {
      throw new Error(`zip 本地文件头损坏：${name}`);
    }
    const localNameLen = u16(bytes, offset + 26);
    const localExtraLen = u16(bytes, offset + 28);
    const dataStart = offset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error(`zip 数据越界：${name}`);
    }
    const compressed = bytes.subarray(dataStart, dataEnd);

    let data: Uint8Array;
    if (entry.method === METHOD_STORE) {
      if (compressed.length !== entry.uncompressedSize) {
        throw new Error(`压缩包条目大小不匹配：${name}`);
      }
      data = new Uint8Array(compressed);
    } else {
      const remaining = maxTotalBytes - totalBytes;
      const inflateCap = Math.min(maxFileBytes, remaining);
      try {
        data = await inflateRaw(compressed, inflateCap);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`解压失败：${name}（${msg}）`);
      }
      if (data.length !== entry.uncompressedSize) {
        throw new Error(`解压后大小不匹配：${name}`);
      }
    }

    if (data.length > maxFileBytes) {
      throw new Error(`压缩包内文件过大（超过 ${maxFileBytes} 字节）：${name}`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`压缩包总解压大小超过上限（最多 ${maxTotalBytes} 字节）`);
    }
    if (crc32(data) !== entry.crc) {
      throw new Error(`CRC32 校验失败：${name}`);
    }
    result.set(name, data);
  }
  return result;
}
