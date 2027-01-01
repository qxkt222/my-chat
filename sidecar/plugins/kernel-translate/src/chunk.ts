/**
 * Text chunking for `@mychat/kernel-translate` — TS port of v0.5.0 `commands/translate/chunk.rs`.
 * Pure module (bundled into `lib/index.js` and the unit-test entry `lib/pure.js`).
 */

/** Per-request byte budget for public engines (Google/DeepL/LibreTranslate); long GETs would 414. */
export const CHUNK_MAX = 4500
/** Per-request byte budget for the local OpenAI-compatible model. */
export const LOCAL_CHUNK_MAX = 8000

/** CRLF / lone CR → LF so `\n\n` paragraph splitting sees Windows text. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
}

/** Hard-split one paragraph at `maxBytes` UTF-8 bytes without cutting a code point. */
export function hardSplit(paragraph: string, maxBytes: number): string[] {
  if (Buffer.byteLength(paragraph, 'utf8') <= maxBytes) return [paragraph]
  const pieces: string[] = []
  let current = ''
  let currentLen = 0
  for (const ch of paragraph) {
    const width = Buffer.byteLength(ch, 'utf8')
    if (currentLen + width > maxBytes && current.length > 0) {
      pieces.push(current)
      current = ''
      currentLen = 0
    }
    current += ch
    currentLen += width
  }
  if (current.length > 0) pieces.push(current)
  return pieces
}

/**
 * Unified chunker: normalize newlines → split on blank lines and re-aggregate up to `maxBytes` →
 * hard-split over-long paragraphs at code-point boundaries.
 */
export function chunkText(text: string, maxBytes: number): string[] {
  const limit = Math.max(16, Math.trunc(maxBytes))
  const normalized = normalizeNewlines(text)
  if (normalized.trim().length === 0) return []
  const chunks: string[] = []
  let buf = ''
  for (const paragraph of normalized.split('\n\n')) {
    if (paragraph.length === 0) continue
    for (const piece of hardSplit(paragraph, limit)) {
      const separator = buf.length === 0 ? 0 : 2
      if (buf.length > 0 && Buffer.byteLength(buf, 'utf8') + separator + Buffer.byteLength(piece, 'utf8') > limit) {
        chunks.push(buf)
        buf = ''
      }
      if (buf.length > 0) buf += '\n\n'
      buf += piece
    }
  }
  if (buf.length > 0) chunks.push(buf)
  return chunks
}
