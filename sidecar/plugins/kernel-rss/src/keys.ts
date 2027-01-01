/**
 * Per-record key escaping shared with the migration converter (@mychat/kernel-migrate util.k, 02 §4):
 * `A-Z a-z 0-9 -` pass through, every other UTF-16 code unit becomes `_<4 hex uppercase>`.
 * Output always satisfies dsh-storage-json's per-record SAFE_KEY_RE `^[a-zA-Z0-9_-]+$`.
 */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}
