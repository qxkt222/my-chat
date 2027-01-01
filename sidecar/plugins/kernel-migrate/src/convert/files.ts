/**
 * Files pass (02 §3.4 / §7.4 / §8.1 D3): copies entries Rust did not copy (dst sha256 verified == src); character_json top-level cards are rewrite-kind (avatarPath → migrated avatar); every copied/rewritten file
 * is recorded in ledger/files.jsonl as {"path","copiedTo","srcSha256","dstSha256"}.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { MigrateEnv } from './env'
import { effectiveManifest } from './manifest'
import type { FileClass } from './manifest'
import { writeFileAtomic } from '../atomic'
import { sha256Hex, toPosix } from '../util'

const FILES_CLASSES: ReadonlySet<FileClass> = new Set(['character_json', 'character_asset', 'preset', 'plugin_v2', 'game', 'generated', 'export'])

function writeAtomic(file: string, data: Uint8Array): void {
  writeFileAtomic(file, data)
}

export function filesDestMap(env: MigrateEnv): Map<string, string> {
  const destByRel = new Map<string, string>()
  for (const entry of effectiveManifest(env).entries) {
    const cls = classifyPathLite(entry.path)
    if (!FILES_CLASSES.has(cls)) continue
    const dest = typeof entry.copiedTo === 'string' && entry.copiedTo !== '' ? toPosix(entry.copiedTo) : `files/${toPosix(entry.path)}`
    destByRel.set(toPosix(entry.path), dest)
  }
  return destByRel
}

export async function convertFiles(env: MigrateEnv): Promise<void> {
  const stat = env.report.stat('files', 'files-manifest')
  const entries = effectiveManifest(env).entries
  // destination map for every file-library class (old-root relative → v6-relative "files/…")
  const destByRel = filesDestMap(env)
  const fileEntries = entries.filter(e => FILES_CLASSES.has(classifyPathLite(e.path)))
  let done = 0
  for (const entry of fileEntries) {
    stat.srcCount += 1
    const rel = toPosix(entry.path)
    const cls = classifyPathLite(rel)
    const destRel = destByRel.get(rel) as string
    const srcAbs = path.join(env.paths.oldRoot, ...rel.split('/'))
    const dstAbs = path.join(env.paths.newRoot, ...destRel.split('/'))
    try {
      if (!existsSync(srcAbs)) {
        stat.rawArchived += 1
        env.report.warn('file-source-missing', rel)
        done += 1
        env.progress.tick('files', done, fileEntries.length, rel)
        continue
      }
      const srcBytes = readFileSync(srcAbs)
      const srcSha = sha256Hex(srcBytes)
      let outBytes: Buffer = srcBytes
      let expectedDstSha = srcSha
      let rewritten = false
      if (cls === 'character_json') {
        try {
          const parsed = JSON.parse(srcBytes.toString('utf8'))
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.avatarPath === 'string' && parsed.avatarPath !== '') {
            const newAvatar = projectAvatarPath(env, parsed.avatarPath, destByRel)
            if (newAvatar !== null && newAvatar !== parsed.avatarPath) {
              parsed.avatarPath = newAvatar
              outBytes = Buffer.from(JSON.stringify(parsed, null, 2) + '\n', 'utf8')
              expectedDstSha = sha256Hex(outBytes)
              rewritten = true
            }
          }
        } catch {
          env.report.warn('corrupt-json', rel)
        }
      }
      // Write when Rust did not copy it, or when this is the avatarPath projection.
      const exists = existsSync(dstAbs)
      const currentSha = exists ? sha256Hex(readFileSync(dstAbs)) : null
      if (rewritten) {
        if (currentSha !== expectedDstSha) writeAtomic(dstAbs, outBytes)
        else stat.skipped += 1
      } else if (!exists) {
        writeAtomic(dstAbs, outBytes)
      } else {
        stat.skipped += 1
      }
      const dstSha = sha256Hex(readFileSync(dstAbs))
      if (dstSha !== expectedDstSha) {
        env.report.fail('files', rel, 'd3-mismatch', 'destination file bytes differ from the expected copy')
      } else {
        stat.dstCount += 1
        stat.roundtripOk += 1
        env.ledger.append('files', { path: rel, copiedTo: destRel, srcSha256: srcSha, dstSha256: dstSha, kind: rewritten ? 'rewrite' : 'copy' })
      }
    } catch (error) {
      env.report.fail('files', rel, 'copy-failed', String((error as Error)?.message ?? error))
    }
    done += 1
    env.progress.tick('files', done, fileEntries.length, rel)
  }
  env.progress.tick('files', done, fileEntries.length, undefined, true)
}

function classifyPathLite(p: string): FileClass {
  // local copy of the classifier to keep this module self-contained for the verify path
  const rel = toPosix(p)
  if (rel.startsWith('characters/')) return /^characters\/[^/]+\.json$/.test(rel) ? 'character_json' : 'character_asset'
  if (rel.startsWith('presets/')) return 'preset'
  if (rel.startsWith('plugins/')) return 'plugin_v2'
  if (rel.startsWith('games/')) return 'game'
  if (rel.startsWith('generated/')) return 'generated'
  if (rel.startsWith('exports/')) return 'export'
  if (rel.startsWith('tavern/')) return 'tavern'
  if (rel.startsWith('simulation/')) return 'simulation'
  if (rel.startsWith('knowledge/')) return 'knowledge'
  if (rel.startsWith('adapters/')) return 'adapter'
  if (rel.startsWith('lorebooks/') || rel === 'lorebook.json') return 'lorebook'
  if (rel.startsWith('reports/')) return 'report'
  if (rel.startsWith('protection/')) return 'protection'
  if (rel.startsWith('plugin-mode/')) return 'plugin_mode'
  if (rel === 'app_mode.txt') return 'app_mode'
  return 'misc'
}

/** Map an old absolute avatarPath into the migrated file library when the avatar was copied there. */
export function projectAvatarPath(env: MigrateEnv, oldPath: string, destByRel: Map<string, string>): string | null {
  const norm = (p: string) => toPosix(p).replace(/\/+$/g, '')
  const oldRoot = norm(env.paths.oldRoot)
  const candidate = norm(oldPath)
  const cmp = process.platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s
  let rel: string | null = null
  if (cmp(candidate).startsWith(cmp(oldRoot) + '/')) rel = candidate.slice(oldRoot.length + 1)
  else if (!path.isAbsolute(oldPath)) rel = candidate.replace(/^\.\//, '')
  if (rel === null) return null
  const dest = destByRel.get(rel)
  if (dest === undefined || !dest.startsWith('files/')) return null
  const abs = path.join(env.paths.newRoot, ...dest.split('/'))
  return abs
}
