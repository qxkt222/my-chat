/**
 * Raw archive pass (02 §0.5 / §4.16): every source record is copied verbatim into `mychat_legacy.records` BEFORE any typed projection. Sled values arrive redacted (`@@secret:<REF>`); old-root files listed
 * by the manifest are archived too (knowledge originals are not duplicated; they live as documents + attachments).
 */
import { readFileSync, statSync } from 'node:fs'
import { putRawRecord, oldFile } from './env'
import { LegacyArchive } from './legacy-archive'
import type { MigrateEnv } from './env'
import { classifyPath, effectiveManifest } from './manifest'
import type { FileClass } from './manifest'
import { sha256Hex } from '../util'

const RAW_NS_BY_CLASS: Partial<Record<FileClass, string>> = {
  character_json: 'character',
  tavern: 'tavern_file',
  simulation: 'sim_file',
  lorebook: 'lorebook_file',
  report: 'report',
  protection: 'protection',
  plugin_mode: 'plugin_mode',
  app_mode: 'app_mode',
  misc: 'misc',
}

const MAX_BINARY_RAW_BYTES = 1024 * 1024

interface RawItem {
  ns: string
  oldKey: string
  value: string
  encoding: 'utf8' | 'base64'
  sha256: string
}

/** Strict UTF-8 decode; null when the bytes are not valid UTF-8. */
export function decodeUtf8Strict(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function needsRaw(cls: FileClass, rel: string): boolean {
  if (RAW_NS_BY_CLASS[cls] !== undefined) return true
  if (cls === 'plugin_v2' && /\/manifest\.json$/.test(rel)) return true
  return false
}

export async function convertRawArchive(env: MigrateEnv): Promise<void> {
  const stat = env.report.stat('raw', 'staging+old-root')
  const legacy = new LegacyArchive(env.paths.dataRoot)
  {
    const manifest = effectiveManifest(env).entries
    const fileItems: Array<{ ns: string; oldKey: string; abs: string; size: number }> = []
    for (const entry of manifest) {
      const cls = classifyPath(entry.path)
      if (!needsRaw(cls, entry.path)) continue
      const abs = oldFile(env, entry.path)
      let size = 0
      try {
        const info = statSync(abs)
        if (!info.isFile()) continue
        size = info.size
      } catch {
        continue
      }
      const ns = RAW_NS_BY_CLASS[cls] ?? 'misc'
      fileItems.push({ ns, oldKey: entry.path, abs, size })
    }
    const sledTotal = [...env.staging.trees.values()].reduce((sum, lines) => sum + lines.length, 0)
    const total = sledTotal + env.staging.lsEntries.length + fileItems.length
    let done = 0
    const emit = async (item: RawItem): Promise<void> => {
      stat.srcCount += 1
      if (item.ns === 'ls') env.state.rawLsTotal += 1
      try {
        const result = await putRawRecord(env, legacy, item)
        stat.dstCount += 1
        stat.roundtripOk += 1
        if (result === 'skipped') {
          stat.skipped += 1
          if (item.ns === 'ls') env.state.rawLsSkipped += 1
        }
      } catch (error) {
        env.report.fail('raw', `${item.ns}/${item.oldKey}`, 'raw-write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('raw', done, total, item.oldKey)
    }

    for (const tree of env.staging.treeOrder) {
      for (const line of env.staging.trees.get(tree) ?? []) {
        if (line.encoding === 'base64' && line.bytes !== undefined) {
          await emit({
            ns: 'sled',
            oldKey: `${tree}/${line.key}`,
            value: line.bytes.toString('base64'),
            encoding: 'base64',
            sha256: sha256Hex(line.bytes),
          })
        } else {
          await emit({ ns: 'sled', oldKey: `${tree}/${line.key}`, value: line.value, encoding: 'utf8', sha256: sha256Hex(line.value) })
        }
      }
    }
    for (const entry of env.staging.lsEntries) {
      await emit({ ns: 'ls', oldKey: entry.key, value: entry.value, encoding: 'utf8', sha256: sha256Hex(entry.value) })
    }
    for (const item of fileItems) {
      let bytes: Buffer
      try {
        bytes = readFileSync(item.abs)
      } catch {
        stat.srcCount += 1
        env.report.fail('raw', `${item.ns}/${item.oldKey}`, 'file-unreadable', 'old-root file could not be read')
        done += 1
        env.progress.tick('raw', done, total, item.oldKey)
        continue
      }
      const text = decodeUtf8Strict(bytes)
      if (text !== null) {
        await emit({ ns: item.ns, oldKey: item.oldKey, value: text, encoding: 'utf8', sha256: sha256Hex(bytes) })
      } else if (bytes.byteLength <= MAX_BINARY_RAW_BYTES) {
        await emit({ ns: item.ns, oldKey: item.oldKey, value: bytes.toString('base64'), encoding: 'base64', sha256: sha256Hex(bytes) })
      } else {
        stat.srcCount += 1
        env.report.drop('raw', 'binary-file-too-large', 1)
        env.report.warn('raw-binary-too-large', item.oldKey)
        done += 1
        env.progress.tick('raw', done, total, item.oldKey)
      }
    }
    env.progress.tick('raw', done, total, undefined, true)
  }
}
