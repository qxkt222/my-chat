#!/usr/bin/env node
// tests/fixtures/plugins/build-fixtures.mjs — 由源目录确定性生成合成插件包（zip）。
// 用法：node tests/fixtures/plugins/build-fixtures.mjs
// 产物（tests/fixtures/plugins/zips/）：
//   v3-ui-notes.mychat3.zip      ← v3-ui-notes/（v3 UI 半：kernel:notes.read + storage:kv + ui:notify）
//   v3-host-kv.mychat3.zip       ← v3-host-kv/（v3 UI 半 + Host 半：高风险确认样本）
//   v2-hello-panel.mychat-plugin ← v2-hello-panel/（v2 兼容：面板 + storage/settings/notify）
//   game-sample.mychat-game      ← game-sample/（.mychat-game：mount(container, api)）
// 仅用 Node 内置模块（zlib.crc32 / deflateRawSync，node ≥ 22.2），零依赖、不联网。

import { deflateRawSync } from "node:zlib";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "zips");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = (CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 最小 zip 写入器（STORE 或 DEFLATE；UTF-8 文件名 flag bit 11；无 data descriptor）。 */
function buildZip(entries, { deflate = true } = {}) {
  const now = new Date(Date.UTC(2027, 0, 1, 0, 0, 0));
  const dosTime =
    ((now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1)) & 0xffff;
  const dosDate =
    (((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate()) &
    0xffff;
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const useDeflate = deflate && data.length > 0;
    const comp = useDeflate ? deflateRawSync(data, { level: 9 }) : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function collect(dir, rel = "") {
  const out = [];
  for (const name of readdirSync(path.join(dir, rel)).sort()) {
    const childRel = rel === "" ? name : `${rel}/${name}`;
    const abs = path.join(dir, childRel);
    if (statSync(abs).isDirectory()) out.push(...collect(dir, childRel));
    else out.push([childRel, readFileSync(abs)]);
  }
  return out;
}

const TARGETS = [
  { dir: "v3-ui-notes", zip: "v3-ui-notes.mychat3.zip" },
  { dir: "v3-host-kv", zip: "v3-host-kv.mychat3.zip" },
  { dir: "v2-hello-panel", zip: "v2-hello-panel.mychat-plugin" },
  { dir: "game-sample", zip: "game-sample.mychat-game" },
];

mkdirSync(OUT, { recursive: true });
for (const target of TARGETS) {
  const entries = collect(path.join(HERE, target.dir));
  const zip = buildZip(entries, { deflate: true });
  writeFileSync(path.join(OUT, target.zip), zip);
  console.log(`${target.zip}: ${entries.length} files, ${zip.length} bytes`);
}
