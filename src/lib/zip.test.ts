// lib/zip.test.ts — 零依赖 zip 读写（STORE / DEFLATE、CRC、路径逃逸、超限）
import { describe, it, expect } from "vitest";
import { crc32, unzip, zipFiles, type ZipEntryInput } from "./zip";

const enc = new TextEncoder();

function bytesOf(text: string): Uint8Array {
  return enc.encode(text);
}

function pseudoRandom(length: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = 0x12345678;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = (x >>> 24) & 0xff;
  }
  return out;
}

function sampleFiles(): ZipEntryInput[] {
  return [
    { name: "empty.txt", data: new Uint8Array(0) },
    { name: "notes/hello.txt", data: bytesOf("hello zip world") },
    { name: "中文/说明.txt", data: bytesOf("中文内容 UTF-8") },
    { name: "bin/random.bin", data: pseudoRandom(2560) },
  ];
}

describe("crc32", () => {
  it("匹配标准测试向量 123456789 → 0xCBF43926", () => {
    expect(crc32(bytesOf("123456789"))).toBe(0xcbf43926);
  });

  it("空数据为 0；结果始终为无符号 32 位", () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
    const value = crc32(pseudoRandom(1000));
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(0xffffffff);
  });
});

describe("zipFiles / unzip roundtrip", () => {
  it("STORE：空文件 / 文本 / 中文名 / 2560B 二进制原样往返", async () => {
    const files = sampleFiles();
    const zip = await zipFiles(files);
    expect(zip[0]).toBe(0x50); // 'P'
    expect(zip[1]).toBe(0x4b); // 'K'
    const out = await unzip(zip);
    expect([...out.keys()].sort()).toEqual(files.map((f) => f.name).sort());
    for (const file of files) {
      const got = out.get(file.name);
      expect(got).toBeInstanceOf(Uint8Array);
      expect(got?.length).toBe(file.data.length);
      expect(got).toEqual(file.data);
    }
  });

  it("DEFLATE：空文件 / 文本 / 二进制往返一致，重复文本被压缩", async () => {
    const files = sampleFiles();
    const zip = await zipFiles(files, { deflate: true });
    const out = await unzip(zip);
    for (const file of files) {
      expect(out.get(file.name)).toEqual(file.data);
    }

    const repetitive = bytesOf("abcabcabc".repeat(200));
    const deflated = await zipFiles([{ name: "r.txt", data: repetitive }], { deflate: true });
    const stored = await zipFiles([{ name: "r.txt", data: repetitive }]);
    expect(deflated.length).toBeLessThan(stored.length);
    expect((await unzip(deflated)).get("r.txt")).toEqual(repetitive);
  });

  it("文件名为 UTF-8 且写 UTF-8 flag（bit 11），方法字节 store=0 / deflate=8", async () => {
    const stored = await zipFiles([{ name: "a.txt", data: bytesOf("x") }]);
    const view = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const flags = view.getUint16(6, true);
    expect(flags & 0x0800).toBe(0x0800);
    expect(view.getUint16(8, true)).toBe(0);
    expect(view.getUint32(18, true)).toBe(1); // compressed size
    expect(view.getUint32(22, true)).toBe(1); // uncompressed size
    // EOCD 在最后 22 字节
    expect(view.getUint32(stored.length - 22, true)).toBe(0x06054b50);

    const deflated = await zipFiles([{ name: "a.txt", data: bytesOf("x".repeat(100)) }], {
      deflate: true,
    });
    const dview = new DataView(deflated.buffer, deflated.byteOffset, deflated.byteLength);
    expect(dview.getUint16(8, true)).toBe(8);
  });

  it("name 规范化：反斜杠 → 正斜杠、去前导 ./", async () => {
    const zip = await zipFiles([
      { name: "dir\\file.txt", data: bytesOf("a") },
      { name: "./root.txt", data: bytesOf("b") },
      { name: ".\\./nested/f.txt", data: bytesOf("c") },
    ]);
    const out = await unzip(zip);
    expect([...out.keys()].sort()).toEqual(["dir/file.txt", "nested/f.txt", "root.txt"]);
  });

  it("空 zip（0 个条目）可往返", async () => {
    const zip = await zipFiles([]);
    const out = await unzip(zip);
    expect(out.size).toBe(0);
  });
});

describe("unzip 安全与校验", () => {
  it("CRC32 不匹配时抛错", async () => {
    const zip = await zipFiles([{ name: "a.txt", data: bytesOf("hello") }]);
    // 本地头 30 字节 + 名字 5 字节 = 数据起点
    const tampered = new Uint8Array(zip);
    const dataStart = 30 + "a.txt".length;
    tampered[dataStart] = (tampered[dataStart] ?? 0) ^ 0xff;
    await expect(unzip(tampered)).rejects.toThrow(/CRC32/);
  });

  it("不是 zip 数据时抛错（缺 EOCD）", async () => {
    await expect(unzip(bytesOf("not a zip file at all"))).rejects.toThrow(/EOCD/);
    await expect(unzip(new Uint8Array(5))).rejects.toThrow(/EOCD/);
  });

  it("拒绝 ../ 路径逃逸与绝对路径", async () => {
    const traversal = await zipFiles([{ name: "../evil.txt", data: bytesOf("x") }]);
    await expect(unzip(traversal)).rejects.toThrow(/路径逃逸|非法/);

    const nested = await zipFiles([{ name: "a/../../evil.txt", data: bytesOf("x") }]);
    await expect(unzip(nested)).rejects.toThrow(/路径逃逸|非法/);

    const absolute = await zipFiles([{ name: "/etc/passwd", data: bytesOf("x") }]);
    await expect(unzip(absolute)).rejects.toThrow(/绝对路径|非法/);
  });

  it("文件名含反斜杠时拒绝（即使不是 writer 写出的）", async () => {
    const zip = await zipFiles([{ name: "a/b.txt", data: bytesOf("x") }]);
    // 把本地头与中央目录里的 '/'（0x2f）改成 '\'（0x5c）
    const tampered = new Uint8Array(zip);
    for (let i = 0; i < tampered.length; i++) {
      if (tampered[i] === 0x2f) tampered[i] = 0x5c;
    }
    await expect(unzip(tampered)).rejects.toThrow(/反斜杠|非法/);
  });

  it("超过 maxFiles / maxFileBytes / maxTotalBytes 抛错", async () => {
    const files = [
      { name: "a.txt", data: new Uint8Array(100) },
      { name: "b.txt", data: new Uint8Array(100) },
      { name: "c.txt", data: new Uint8Array(100) },
    ];
    const zip = await zipFiles(files);
    await expect(unzip(zip, { maxFiles: 2 })).rejects.toThrow(/条目数超过上限/);
    await expect(unzip(zip, { maxFileBytes: 50 })).rejects.toThrow(/文件过大/);
    await expect(unzip(zip, { maxTotalBytes: 150 })).rejects.toThrow(/总解压大小超过上限/);
    // 边界值刚好允许
    const ok = await unzip(zip, { maxFiles: 3, maxFileBytes: 100, maxTotalBytes: 300 });
    expect(ok.size).toBe(3);
  });

  it("DEFLATE 压缩炸弹：声明 uncompressedSize 很小但实际解压远超上限 → 流内截断抛错", async () => {
    // 2MB 重复数据压缩后只有几 KB；伪造中央目录/本地头的 uncompressedSize = 16
    const big = new Uint8Array(2 * 1024 * 1024);
    big.fill(0x61);
    const zip = await zipFiles([{ name: "bomb.txt", data: big }], { deflate: true });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    view.setUint32(22, 16, true); // 本地头 uncompressedSize
    let centralOffset = -1;
    for (let i = 0; i + 4 <= zip.length; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        centralOffset = i;
        break;
      }
    }
    expect(centralOffset).toBeGreaterThan(0);
    view.setUint32(centralOffset + 24, 16, true); // 中央目录 uncompressedSize

    await expect(unzip(zip, { maxFileBytes: 64 * 1024 })).rejects.toThrow(
      /压缩数据超过大小上限|解压失败/
    );
  });

  it("正常 DEFLATE：恰好等于上限的解压通过，少 1 字节则拒绝", async () => {
    const text = "xyz".repeat(400); // 1200 字节
    const zip = await zipFiles([{ name: "ok.txt", data: bytesOf(text) }], { deflate: true });
    const ok = await unzip(zip, { maxFileBytes: 1200, maxTotalBytes: 1200 });
    expect(new TextDecoder().decode(ok.get("ok.txt"))).toBe(text);
    await expect(unzip(zip, { maxFileBytes: 1199 })).rejects.toThrow(
      /超过大小上限|解压失败|文件过大/
    );
    await expect(unzip(zip, { maxTotalBytes: 1199 })).rejects.toThrow(/超过大小上限|解压失败/);
  });

  it("截断的中央目录 / 本地头抛错", async () => {
    const zip = await zipFiles([{ name: "a.txt", data: bytesOf("hello") }]);
    const truncated = zip.subarray(0, zip.length - 10);
    await expect(unzip(truncated)).rejects.toThrow();
    const badLocal = new Uint8Array(zip);
    badLocal[0] = 0x00;
    await expect(unzip(badLocal)).rejects.toThrow(/本地文件头/);
  });
});
