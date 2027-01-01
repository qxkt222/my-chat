/**
 * Text chunking — exact port of v0.5.0 `db/knowledge/chunks.rs` (clamp_chunk_params / chunk_text).
 * Sizes are counted in Unicode scalar values (Rust `chars`), while the "whole document fits" shortcut
 * compares the UTF-8 BYTE length with chunkSize exactly like the Rust original.
 */
export const MAX_CHUNK_SIZE = 20_000

function toCount(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.trunc(n))
}

/** Clamp chunk parameters to a safe range (RS-06): chunkSize ∈ [1, MAX_CHUNK_SIZE], overlap ≤ chunkSize − 1. */
export function clampChunkParams(chunkSize: unknown, overlap: unknown): [number, number] {
  const size = Math.min(Math.max(toCount(chunkSize, 500), 1), MAX_CHUNK_SIZE)
  const ov = Math.min(toCount(overlap, 50), size - 1)
  return [size, ov]
}

/** Split text into overlapping fixed-size chunks (Unicode scalar values). Never loops forever. */
export function chunkText(text: string, chunkSize: number, overlap: number): string[] {
  const [size, ov] = clampChunkParams(chunkSize, overlap)
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return []
  if (Buffer.byteLength(trimmed, 'utf8') <= size) return [trimmed]
  const chars = Array.from(trimmed)
  const chunks: string[] = []
  let start = 0
  while (start < chars.length) {
    const end = Math.min(start + size, chars.length)
    chunks.push(chars.slice(start, end).join(''))
    if (end >= chars.length) break
    const nextStart = end - ov
    if (nextStart <= start) break
    start = nextStart
  }
  return chunks
}
