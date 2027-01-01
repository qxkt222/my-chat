/**
 * tests/migration/lib/zstd.mjs — decode DSH session logs (`.jsonl.zstd`) independently of DSH's own code.
 *
 * DSH's session persistence appends one zstd frame per batch (header frame + event frames), so a log is
 * a CONCATENATION of zstd frames. Node's `zstdDecompress` stream stops after the first frame, so we
 * walk the frame headers ourselves (RFC 8878 §3.1) and decompress every frame with zstdDecompressSync.
 */
import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xfd2fb528
const SKIPPABLE_MASK = 0xfffffff0
const SKIPPABLE_MAGIC = 0x184d2a50

/**
 * Scan the frame boundaries of a zstd buffer (possibly multi-frame).
 * @param {Buffer} buf
 * @returns {{start:number,end:number,skippable:boolean}[]}
 */
export function scanZstdFrames(buf) {
  const frames = []
  let pos = 0
  while (pos < buf.length) {
    const start = pos
    if (pos + 4 > buf.length) throw new Error(`truncated zstd frame header at ${pos}`)
    const magic = buf.readUInt32LE(pos)
    if ((magic & SKIPPABLE_MASK) >>> 0 === SKIPPABLE_MAGIC) {
      const size = buf.readUInt32LE(pos + 4)
      pos += 8 + size
      frames.push({ start, end: pos, skippable: true })
      continue
    }
    if (magic !== ZSTD_MAGIC) throw new Error(`bad zstd magic 0x${magic.toString(16)} at offset ${pos}`)
    pos += 4
    const fhd = buf[pos]
    pos += 1
    const fcsFlag = fhd >> 6
    const singleSegment = (fhd >> 5) & 1
    const checksumFlag = (fhd >> 2) & 1
    const dictIdFlag = fhd & 3
    if (!singleSegment) pos += 1 // window descriptor
    pos += [0, 1, 2, 4][dictIdFlag] // dictionary id
    pos += [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag] // frame content size
    for (;;) {
      if (pos + 3 > buf.length) throw new Error(`truncated zstd block header at ${pos}`)
      const bh = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16)
      pos += 3
      const last = bh & 1
      const type = (bh >> 1) & 3
      const size = bh >>> 3
      if (type === 0 || type === 2) pos += size
      else if (type === 1) pos += 1
      else throw new Error(`reserved zstd block type at ${pos - 3}`)
      if (last) break
    }
    if (checksumFlag) pos += 4
    if (pos > buf.length) throw new Error(`zstd frame overruns buffer (start=${start}, end=${pos}, len=${buf.length})`)
    frames.push({ start, end: pos, skippable: false })
  }
  return frames
}

/**
 * Decode every frame of a (multi-frame) zstd buffer and return the concatenated UTF-8 text.
 * @param {Buffer} buf
 * @returns {string}
 */
export function decodeZstdFrames(buf) {
  const out = []
  for (const f of scanZstdFrames(buf)) {
    if (f.skippable) continue
    out.push(zstdDecompressSync(buf.subarray(f.start, f.end)))
  }
  return Buffer.concat(out).toString('utf8')
}

/** Decode and split into non-empty lines. */
export function decodeZstdLines(buf) {
  return decodeZstdFrames(buf)
    .split('\n')
    .map(l => l.replace(/\r$/, ''))
    .filter(l => l.length > 0)
}
