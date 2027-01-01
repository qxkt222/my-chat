/**
 * tests/migration/lib/session-path.mjs — the DSH jsonl session storage path rules, re-implemented
 * independently of DSH code so the migration suite asserts the on-disk layout from the contract:
 *   - project directory = `projectKey(header.cwd)` (dsh-session-persistence-jsonl `projectKey`);
 *   - session directory = `encodeSegment(sessionId)` (`encodeSegment` of the same package).
 * A migrated header records `cwd = <v6>/workspace`, so its log lives under
 * `sessions/<projectKey(<v6>/workspace)>/<encodeSegment(sessionId)>/session.v4.jsonl.zstd`.
 */

/** Encode an arbitrary id as one path segment: `[A-Za-z0-9._-]` stay literal, anything else → `~XXXX`. */
export function encodeSegment(raw) {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    const code = raw.charCodeAt(i)
    if (ch === '~' || !/^[A-Za-z0-9._-]$/.test(ch)) out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
    else out += ch
  }
  return out
}

/**
 * DSH project directory name for a session `cwd`: `/`, `\`, `:` runs collapse to `-`; other unsafe
 * code units become `~XXXX`; leading `-`s are dropped and the result is wrapped as `--<key>--`
 * (bounded to 251 characters).
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('projectKey requires a non-empty cwd')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}
