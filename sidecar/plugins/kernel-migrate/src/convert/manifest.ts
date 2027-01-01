/**
 * Old-root file classification. Uses `<v6>/migration/staging/files-manifest.json` from the Rust collect phase; when absent (CLI-only runs) it walks the old root read-only with the same exclusions.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ManifestEntry } from '../staging'
import { sha256Hex, toPosix } from '../util'
import type { MigrateEnv } from './env'

export type FileClass =
  | 'character_json'
  | 'character_asset'
  | 'tavern'
  | 'simulation'
  | 'lorebook'
  | 'adapter'
  | 'knowledge'
  | 'report'
  | 'protection'
  | 'plugin_mode'
  | 'app_mode'
  | 'preset'
  | 'plugin_v2'
  | 'game'
  | 'generated'
  | 'export'
  | 'misc'

export function classifyPath(rel: string): FileClass {
  const p = toPosix(rel)
  if (p === 'lorebook.json') return 'lorebook'
  if (p === 'app_mode.txt') return 'app_mode'
  if (p.startsWith('characters/')) return /^characters\/[^/]+\.json$/.test(p) ? 'character_json' : 'character_asset'
  if (p.startsWith('lorebooks/')) return 'lorebook'
  if (p.startsWith('tavern/')) return 'tavern'
  if (p.startsWith('simulation/')) return 'simulation'
  if (p.startsWith('adapters/')) return 'adapter'
  if (p.startsWith('knowledge/')) return 'knowledge'
  if (p.startsWith('reports/')) return 'report'
  if (p.startsWith('protection/')) return 'protection'
  if (p.startsWith('plugin-mode/')) return 'plugin_mode'
  if (p.startsWith('presets/')) return 'preset'
  if (p.startsWith('plugins/')) return 'plugin_v2'
  if (p.startsWith('games/')) return 'game'
  if (p.startsWith('generated/')) return 'generated'
  if (p.startsWith('exports/')) return 'export'
  return 'misc'
}

const EXCLUDED_TOP = new Set([
  'sled_db',
  'components',
  'updates',
  'v6',
  'chat_errors.log',
  'restore_error.log',
  'migration_error.log',
  'migration_pending.txt',
  'sled_import.pending.json',
])

function excludedTop(name: string): boolean {
  if (EXCLUDED_TOP.has(name)) return true
  if (name.toLowerCase().endsWith('.log')) return true
  if (name.startsWith('migration-snapshot-')) return true
  if (name.startsWith('my-chat-backup')) return true
  if (name.startsWith('v6.rolledback')) return true
  return false
}

function walkOldRoot(oldRoot: string): ManifestEntry[] {
  const out: ManifestEntry[] = []
  const visit = (dir: string, rel: string, depth: number): void => {
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      const abs = path.join(dir, name)
      const childRel = rel === '' ? name : `${rel}/${name}`
      if (depth === 0 && excludedTop(name)) continue
      let info
      try {
        info = statSync(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        visit(abs, childRel, depth + 1)
      } else if (info.isFile()) {
        let sha = ''
        try {
          sha = sha256Hex(readFileSync(abs))
        } catch {
          continue
        }
        out.push({ path: toPosix(childRel), size: info.size, sha256: sha, copiedTo: null })
      }
    }
  }
  visit(oldRoot, '', 0)
  return out
}

/** Manifest entries to use for this run (Rust manifest if present and non-empty, else walk). */
export function effectiveManifest(env: MigrateEnv): { entries: ManifestEntry[]; derived: boolean } {
  if (env.staging.manifest.entries.length > 0) return { entries: env.staging.manifest.entries, derived: false }
  if (existsSync(env.paths.oldRoot)) {
    const walked = walkOldRoot(env.paths.oldRoot)
    if (walked.length > 0) return { entries: walked, derived: true }
  }
  return { entries: env.staging.manifest.entries, derived: false }
}
