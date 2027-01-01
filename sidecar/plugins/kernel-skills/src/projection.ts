/**
 * One-way SKILL.md projection writer (FR-AGENT-2 / 02 §4.7).
 *
 * Layout: `<skillsRoot>/<slug>/SKILL.md` where `skillsRoot = <DSH_HOME>/skills` (the `user-dsh`
 * root scanned by `@deepseek-ai/dsh-skill-filesystem`). The domain `mychat_skills` is the single
 * source of truth; this projector regenerates files from the domain at boot and after every write.
 *
 * Ownership: this package is the only runtime writer. A small manifest
 * `<skillsRoot>/.mychat-projection.json` records the slugs this projector created, so removed
 * skills are cleaned up without ever touching foreign directories (`.system`, hand-placed
 * skills, bundled roots live elsewhere).
 *
 * IO is synchronous (small files) and atomic (sibling tmp + rename with Windows retry).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PROJECTION_MANIFEST, SKILL_FILE_NAME, isValidSlug, renderSkillMarkdown } from './core'
import type { SkillRecord } from './core'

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

export interface RegenerateResult {
  written: number
  unchanged: number
  removed: string[]
  total: number
}

export interface ProjectionStatusEntry {
  id: string
  slug: string
  file: string
  exists: boolean
  bytes: number
}

export class SkillProjector {
  readonly skillsRoot: string
  readonly manifestPath: string

  constructor(skillsRoot: string) {
    this.skillsRoot = skillsRoot
    this.manifestPath = path.join(skillsRoot, PROJECTION_MANIFEST)
  }

  /** Slugs this projector previously wrote (tolerates a missing/corrupt manifest). */
  readManifest(): string[] {
    try {
      const raw = JSON.parse(readFileSync(this.manifestPath, 'utf8'))
      const slugs = Array.isArray(raw?.slugs) ? raw.slugs : []
      return slugs.filter((s: unknown): s is string => isValidSlug(s))
    } catch {
      return []
    }
  }

  private writeManifest(slugs: readonly string[]): void {
    mkdirSync(this.skillsRoot, { recursive: true })
    const unique = [...new Set(slugs)].sort()
    writeFileAtomic(this.manifestPath, JSON.stringify({ version: 1, slugs: unique }, null, 2) + '\n')
  }

  skillFile(slug: string): string {
    return path.join(this.skillsRoot, slug, SKILL_FILE_NAME)
  }

  private writeSkillFile(record: SkillRecord): { written: boolean } {
    const slug = record.slug
    if (!isValidSlug(slug)) throw new Error(`kernel-skills: refusing to project invalid slug ${JSON.stringify(slug)}`)
    const file = this.skillFile(slug)
    const content = renderSkillMarkdown(record)
    let existing: string | null = null
    try {
      existing = readFileSync(file, 'utf8')
    } catch {
      existing = null
    }
    if (existing === content) return { written: false }
    writeFileAtomic(file, content)
    return { written: true }
  }

  private removeSlugDir(slug: string): boolean {
    if (!isValidSlug(slug)) return false
    const dir = path.join(this.skillsRoot, slug)
    try {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return false
      rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  /** Regenerate the whole projection from the domain records; returns counts. */
  regenerate(records: readonly SkillRecord[]): RegenerateResult {
    mkdirSync(this.skillsRoot, { recursive: true })
    const current: string[] = []
    let written = 0
    let unchanged = 0
    for (const record of records) {
      if (!isValidSlug(record.slug)) continue
      current.push(record.slug)
      const result = this.writeSkillFile(record)
      if (result.written) written += 1
      else unchanged += 1
    }
    const currentSet = new Set(current)
    const previous = this.readManifest()
    const removed: string[] = []
    for (const slug of previous) {
      if (currentSet.has(slug)) continue
      if (this.removeSlugDir(slug)) removed.push(slug)
    }
    this.writeManifest(current)
    return { written, unchanged, removed, total: records.length }
  }

  /** Project one record after a write; drops the old slug directory if the slug changed. */
  projectOne(record: SkillRecord, previousSlug?: string | null): { written: boolean; removedPrevious: boolean } {
    const result = this.writeSkillFile(record)
    let removedPrevious = false
    if (previousSlug && previousSlug !== record.slug && isValidSlug(previousSlug)) {
      removedPrevious = this.removeSlugDir(previousSlug)
    }
    const manifest = new Set(this.readManifest())
    if (previousSlug && previousSlug !== record.slug) manifest.delete(previousSlug)
    manifest.add(record.slug)
    this.writeManifest([...manifest])
    return { written: result.written, removedPrevious }
  }

  /** Remove one projected skill directory after a domain delete. */
  removeOne(slug: string): boolean {
    const removed = this.removeSlugDir(slug)
    const manifest = this.readManifest().filter(s => s !== slug)
    try {
      if (existsSync(this.skillsRoot)) this.writeManifest(manifest)
    } catch {
      /* manifest refresh is best effort */
    }
    return removed
  }

  /** Read-only projection status for diagnostics. */
  status(records: readonly SkillRecord[]): ProjectionStatusEntry[] {
    return records.map(record => {
      const slug = record.slug
      const file = isValidSlug(slug) ? this.skillFile(slug) : ''
      let exists = false
      let bytes = 0
      try {
        if (file !== '' && existsSync(file)) {
          exists = true
          bytes = statSync(file).size
        }
      } catch {
        exists = false
      }
      return { id: record.id, slug, file: file === '' ? '' : `skills/${slug}/${SKILL_FILE_NAME}`, exists, bytes }
    })
  }

  /** Files currently under the skills root (top-level names; diagnostics/tests). */
  listRoot(): string[] {
    try {
      return readdirSync(this.skillsRoot).sort()
    } catch {
      return []
    }
  }
}
