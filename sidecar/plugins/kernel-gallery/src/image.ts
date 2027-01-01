/**
 * Pure image helpers for `@mychat/kernel-gallery`: magic-byte sniffing, header-only dimension parsing
 * (PNG / JPEG / GIF / WebP / BMP; AVIF is accepted without dimensions) and base64 decoding.
 * No native/image dependency — thumbnails are produced by the frontend (canvas `createImageBitmap`) or
 * fall back to the original file; see core.ts.
 */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/bmp' | 'image/avif'

export const IMAGE_MIMES: readonly ImageMime[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif']

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
}

const MIME_BY_EXT: Record<string, ImageMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

export function extensionForMime(mime: string): string | null {
  return EXT_BY_MIME[String(mime ?? '').toLowerCase()] ?? null
}

export function mimeForExtension(filePath: string): ImageMime | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(filePath ?? ''))
  if (m === null) return null
  return MIME_BY_EXT[m[1]!.toLowerCase()] ?? null
}

function asBuffer(bytes: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Detect the image type from magic bytes. Returns null for anything that is not one of the six formats. */
export function sniffImageMime(bytes: Uint8Array | Buffer): ImageMime | null {
  const b = asBuffer(bytes)
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6) {
    const head = b.subarray(0, 6).toString('latin1')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  if (b.length >= 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const boxSize = b.readUInt32BE(0)
    const end = Math.min(b.length, Math.max(12, Math.min(boxSize, 64)))
    const brands = b.subarray(8, end).toString('latin1')
    if (brands.includes('avif') || brands.includes('avis')) return 'image/avif'
  }
  return null
}

function pngSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 24) return null
  // IHDR must be the first chunk: length(4) 'IHDR'(4) width(4) height(4) at offsets 8..24
  if (b.subarray(12, 16).toString('latin1') !== 'IHDR') return null
  const width = b.readUInt32BE(16)
  const height = b.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : null
}

function gifSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 10) return null
  const width = b.readUInt16LE(6)
  const height = b.readUInt16LE(8)
  return width > 0 && height > 0 ? { width, height } : null
}

function bmpSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 26) return null
  const dibSize = b.readUInt32LE(14)
  if (dibSize === 12) {
    // BITMAPCOREHEADER: 16-bit dims
    const width = b.readUInt16LE(18)
    const height = b.readUInt16LE(20)
    return width > 0 && height > 0 ? { width, height } : null
  }
  const width = b.readInt32LE(18)
  const height = b.readInt32LE(22)
  const absH = Math.abs(height)
  return width > 0 && absH > 0 ? { width, height: absH } : null
}

function webpSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 30) return null
  const chunk = b.subarray(12, 16).toString('latin1')
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
    const width = b.readUInt16LE(26) & 0x3fff
    const height = b.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null
    const bits = b.readUInt32LE(21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8X') {
    const width = 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16))
    const height = 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16))
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function jpegSize(b: Buffer): { width: number; height: number } | null {
  let offset = 2
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) {
      offset += 1
      continue
    }
    let marker = b[offset + 1]!
    while (marker === 0xff && offset + 2 < b.length) {
      offset += 1
      marker = b[offset + 1]!
    }
    offset += 2
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue
    if (offset + 2 > b.length) return null
    const length = b.readUInt16BE(offset)
    if (length < 2) return null
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
    if (isSof) {
      if (offset + 7 > b.length) return null
      const height = b.readUInt16BE(offset + 3)
      const width = b.readUInt16BE(offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (marker === 0xda || marker === 0xd9) return null
    offset += length
  }
  return null
}

/** Header-only dimension probe for a known mime (null when the bytes are truncated/malformed). */
export function probeImageSize(bytes: Uint8Array | Buffer, mime: ImageMime | string): { width: number; height: number } | null {
  const b = asBuffer(bytes)
  switch (mime) {
    case 'image/png':
      return pngSize(b)
    case 'image/gif':
      return gifSize(b)
    case 'image/bmp':
      return bmpSize(b)
    case 'image/webp':
      return webpSize(b)
    case 'image/jpeg':
      return jpegSize(b)
    default:
      return null
  }
}

export interface ImageInfo {
  mime: ImageMime
  ext: string
  width: number
  height: number
  kind: 'image' | 'gif'
}

/** Sniff + probe one image blob; null when the bytes are not a supported image. */
export function probeImage(bytes: Uint8Array | Buffer): ImageInfo | null {
  const mime = sniffImageMime(bytes)
  if (mime === null) return null
  const size = probeImageSize(bytes, mime)
  return { mime, ext: extensionForMime(mime)!, width: size?.width ?? 0, height: size?.height ?? 0, kind: mime === 'image/gif' ? 'gif' : 'image' }
}

/** Decode a base64 payload (plain or `data:<mime>;base64,…`). Throws on invalid input. */
export function decodeBase64Image(data: string): Buffer {
  const raw = String(data ?? '').trim().replace(/^data:[^;,]+(?:;[^,]*)?;base64,/i, '').replace(/\s+/g, '')
  if (raw === '' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) throw new Error('invalid base64 payload')
  return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/** Normalize a tag list: trim, drop empties, de-duplicate (case-sensitive), at most 64 tags of 64 chars. */
export function normalizeTags(tags: unknown): string[] {
  if (tags === undefined || tags === null) return []
  if (!Array.isArray(tags)) throw new Error('tags must be an array of strings')
  const out: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') throw new Error('tags must be an array of strings')
    const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 64)
    if (clean !== '' && !out.includes(clean)) out.push(clean)
    if (out.length >= 64) break
  }
  return out
}

export function toStringArray(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error(`${name} must be an array of strings`)
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`${name} must be an array of non-empty strings`)
    if (!out.includes(raw.trim())) out.push(raw.trim())
  }
  return out
}
