/**
 * `v6/files/presets/*.json` file layer for `presets` (02 §3.4: PromptPreset files `presets/<id>.json`
 * + `presets/roster-index.json`, byte-copied by the migration). Pure fs, synchronous, atomic
 * writes; every name goes through `validatePresetFileName` and the resolved path is re-checked to
 * stay inside the presets directory.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MAX_PRESET_FILE_BYTES, presetFileKind, presetsError, summarizePresetJson, validatePresetFileName } from './core'
import type { PresetFileSummary } from './core'

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Atomic write: sibling tmp file → rename (retried on Windows sharing violations). */
export function writeFileAtomic(file: string, data: string): void {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  writeFileSync(tmp, data, 'utf8')
  let lastError: unknown
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      renameSync(tmp, file)
      return
    } catch (error: any) {
      lastError = error
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) break
      sleepSync(15 * (attempt + 1))
    }
  }
  try {
    rmSync(tmp, { force: true })
  } catch {
    /* best effort */
  }
  throw lastError
}

export interface PresetFileEntry {
  name: string
  kind: 'roster-index' | 'preset' | 'other'
  bytes: number
  mtimeMs: number
  summary: PresetFileSummary | null
  parseError: boolean
}

export interface PresetFileList {
  dir: string
  files: PresetFileEntry[]
  total: number
}

export class PresetsFiles {
  readonly dir: string

  constructor(filesRoot: string) {
    this.dir = path.join(filesRoot, 'presets')
  }

  /** Resolve one validated file name inside the presets directory (defence against traversal). */
  resolve(name: unknown): { name: string; file: string } {
    const valid = validatePresetFileName(name)
    const file = path.resolve(this.dir, valid)
    const root = path.resolve(this.dir) + path.sep
    if (!file.startsWith(root)) throw presetsError('presets/invalid-file-name', `file name ${JSON.stringify(valid)} escapes the presets directory`)
    return { name: valid, file }
  }

  list(): PresetFileList {
    const files: PresetFileEntry[] = []
    if (!existsSync(this.dir)) return { dir: this.dir, files, total: 0 }
    let names: string[] = []
    try {
      names = readdirSync(this.dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith('.') && entry.name.toLowerCase().endsWith('.json'))
        .map(entry => entry.name)
    } catch {
      return { dir: this.dir, files, total: 0 }
    }
    for (const name of names.sort()) {
      let bytes = 0
      let mtimeMs = 0
      try {
        const stat = statSync(path.join(this.dir, name))
        bytes = stat.size
        mtimeMs = Math.trunc(stat.mtimeMs)
      } catch {
        continue
      }
      const kind = presetFileKind(name)
      let summary: PresetFileSummary | null = null
      let parseError = false
      if (bytes <= MAX_PRESET_FILE_BYTES) {
        try {
          summary = summarizePresetJson(JSON.parse(readFileSync(path.join(this.dir, name), 'utf8')))
        } catch {
          parseError = true
        }
      }
      files.push({ name, kind, bytes, mtimeMs, summary, parseError })
    }
    return { dir: this.dir, files, total: files.length }
  }

  read(name: unknown): { name: string; content: string; bytes: number } {
    const resolved = this.resolve(name)
    if (!existsSync(resolved.file)) throw presetsError('presets/file-not-found', `preset file ${JSON.stringify(resolved.name)} does not exist`, { name: resolved.name })
    let stat
    try {
      stat = statSync(resolved.file)
    } catch {
      throw presetsError('presets/file-not-found', `preset file ${JSON.stringify(resolved.name)} does not exist`, { name: resolved.name })
    }
    if (!stat.isFile()) throw presetsError('presets/file-not-found', `preset file ${JSON.stringify(resolved.name)} is not a regular file`, { name: resolved.name })
    if (stat.size > MAX_PRESET_FILE_BYTES) {
      throw presetsError('presets/file-too-large', `preset file ${JSON.stringify(resolved.name)} exceeds ${MAX_PRESET_FILE_BYTES} bytes`, { name: resolved.name, bytes: stat.size })
    }
    const content = readFileSync(resolved.file, 'utf8')
    return { name: resolved.name, content, bytes: Buffer.byteLength(content, 'utf8') }
  }

  write(name: unknown, content: unknown): { name: string; bytes: number; created: boolean } {
    const resolved = this.resolve(name)
    if (typeof content !== 'string') throw presetsError('presets/invalid-argument', 'content must be a string')
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_PRESET_FILE_BYTES) {
      throw presetsError('presets/file-too-large', `preset file content exceeds ${MAX_PRESET_FILE_BYTES} bytes`, { name: resolved.name, bytes })
    }
    try {
      JSON.parse(content)
    } catch (error) {
      throw presetsError('presets/invalid-json', `preset file content must be valid JSON: ${error instanceof Error ? error.message : String(error)}`, { name: resolved.name })
    }
    const created = !existsSync(resolved.file)
    writeFileAtomic(resolved.file, content)
    return { name: resolved.name, bytes, created }
  }

  remove(name: unknown): { name: string; deleted: boolean } {
    const resolved = this.resolve(name)
    if (!existsSync(resolved.file)) return { name: resolved.name, deleted: false }
    rmSync(resolved.file, { force: true })
    return { name: resolved.name, deleted: true }
  }
}
