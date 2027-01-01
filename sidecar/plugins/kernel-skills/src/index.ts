/**
 * @mychat/kernel-skills — `skillStore` Remote namespace (00-FREEZE §5.2 #3; owner W5-C).
 *
 * Authority = `mychat_skills` storage domain (single layout, 02 §4.7). Projection =
 * `$DSH_HOME/skills/<slug>/SKILL.md`, regenerated from the domain at boot and after every write
 * by this package alone (FR-AGENT-2). DSH's own `skills` registry (`dsh-skill-filesystem`) reads
 * the projected files for runtime listing/invocation; it is never written through.
 *
 * Legacy v0.5.0 `Skill` fields are adapted on save (`system_prompt`, `tags_json`, `tools_json`,
 * `memory_tags`, `lite_enabled`); `tools_json` → tool allowlist via `toolAllowlist(id)`.
 *
 * All Remote methods use plain identifier parameters (SRC-mode wire names are the parameter names).
 */
import path from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { skillsDomainSpec } from './spec'
import { SkillProjector } from './projection'
import {
  PACKAGE,
  assignSlug,
  dshSkillFileFor,
  isValidSlug,
  legacyToolAllowlist,
  normalizeSkillInput,
  recordKey,
  sortForList,
  toView,
} from './core'
import type { SkillRecord } from './core'

function remoteError(code: string, message: string, details: Record<string, unknown> = {}): RemoteError {
  return new RemoteError(code, message, details as any)
}

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

function wrapFailure(code: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  return remoteError(code, error instanceof Error ? error.message : String(error))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `<DSH_HOME>/skills` from explicit config or the DSH_HOME env (never falls back to `~/.dsh`). */
export function resolveSkillsRoot(dshHome: unknown): string | null {
  const configured = typeof dshHome === 'string' && dshHome.trim() !== '' ? dshHome.trim() : undefined
  const envHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : undefined
  const home = configured ?? envHome
  return home === undefined ? null : path.join(path.resolve(home), 'skills')
}

export class SkillsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private domainPromise: Promise<any> | null = null
  private readonly skillsRoot: string | null
  private readonly projector: SkillProjector | null
  private readonly now: () => string
  private lastProjectionError: string | null = null

  constructor(ctx: Context, config: any = {}) {
    super(ctx, 'skillStore')
    this.skillsRoot = resolveSkillsRoot(config?.dshHome)
    this.projector = this.skillsRoot === null ? null : new SkillProjector(this.skillsRoot)
    this.now = typeof config?.now === 'function' ? config.now : () => new Date().toISOString()
  }

  async [Service.init]() {
    const ctx: any = this.ctx
    try {
      await this.openDomain()
    } catch (error) {
      ctx.logger?.warn?.(`kernel-skills: mychat_skills domain did not open at boot: ${errorMessage(error)}`)
    }
    if (this.projector === null) {
      this.lastProjectionError = 'skills root unavailable (DSH_HOME is not set)'
      ctx.logger?.warn?.(`kernel-skills: ${this.lastProjectionError}; SKILL.md projection skipped`)
      return
    }
    // Boot-time regeneration of the one-way projection from the domain (FR-AGENT-2).
    try {
      await this.regenerateFromDomain()
      this.lastProjectionError = null
    } catch (error) {
      this.lastProjectionError = errorMessage(error)
      ctx.logger?.warn?.(`kernel-skills: boot projection failed: ${this.lastProjectionError}`)
    }
  }

  // ── domain plumbing ──────────────────────────────────────────────────────────────────────────

  private openDomain(): Promise<any> {
    if (this.domainPromise) return this.domainPromise
    const ctx: any = this.ctx
    const pending = (async () => {
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw remoteError('skillStore/store-unavailable', 'mychat_skills storage is unavailable')
      const existing = typeof facility.get === 'function' ? facility.get('mychat_skills') : undefined
      if (existing) return existing
      const domain = await facility.open(skillsDomainSpec)
      try {
        ctx.effect(
          () => async () => {
            try {
              await domain.close()
            } catch {
              /* best effort on teardown */
            }
          },
          'kernel-skills.domainClose',
        )
      } catch {
        /* effect registration is best-effort outside a live fiber */
      }
      return domain
    })()
    this.domainPromise = pending
    pending.catch(() => {
      if (this.domainPromise === pending) this.domainPromise = null
    })
    return pending
  }

  private async table(): Promise<any> {
    const domain = await this.openDomain()
    return domain.table('skills')
  }

  private records(table: any): SkillRecord[] {
    const out: SkillRecord[] = []
    for (const [, value] of table.entries()) out.push(value as SkillRecord)
    return out
  }

  private findKey(table: any, id: string): string | null {
    const direct = recordKey(id)
    if (table.get(direct) !== undefined) return direct
    for (const [key, value] of table.entries()) {
      if ((value as SkillRecord)?.id === id) return key
    }
    return null
  }

  private requireProjector(): SkillProjector {
    if (this.projector === null) throw remoteError('skillStore/skills-home-unavailable', 'DSH_HOME is not configured; the SKILL.md projection root is unavailable')
    return this.projector
  }

  /** Repair slugs / dshSkillFile drift, then regenerate the whole projection. */
  private async regenerateFromDomain(): Promise<{ written: number; unchanged: number; removed: string[]; total: number; repaired: number }> {
    const table = await this.table()
    const records = this.records(table)
    const taken = new Set<string>()
    let repaired = 0
    for (const record of records) {
      if (isValidSlug(record.slug)) taken.add(record.slug)
    }
    for (const record of records) {
      let changed = false
      if (!isValidSlug(record.slug)) {
        const slug = assignSlug(record.name, record.id, taken)
        taken.add(slug)
        record.slug = slug
        changed = true
      }
      const expected = dshSkillFileFor(record.slug)
      if (record.dshSkillFile !== expected) {
        record.dshSkillFile = expected
        changed = true
      }
      if (changed) {
        repaired += 1
        await table.put(recordKey(record.id), record)
      }
    }
    const result = this.requireProjector().regenerate(records)
    return { ...result, repaired }
  }

  // ── Remote: ns `skillStore` ──────────────────────────────────────────────────────────────────

  /** Liveness probe (W3 S1 contract). */
  ping() {
    return { pong: true, namespace: 'skillStore', package: PACKAGE, stub: false }
  }

  async list() {
    try {
      const table = await this.table()
      const sorted = sortForList(this.records(table))
      return { skills: sorted.map(r => toView(r, false)), total: sorted.length }
    } catch (error) {
      throw wrapFailure('skillStore/list-failed', error)
    }
  }

  async get(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('skillStore/invalid-argument', 'id must be a non-empty string')
    try {
      const table = await this.table()
      const key = this.findKey(table, id)
      const record = key === null ? undefined : (table.get(key) as SkillRecord | undefined)
      return { skill: record ? toView(record, true) : null }
    } catch (error) {
      throw wrapFailure('skillStore/get-failed', error)
    }
  }

  /**
   * Create or update one skill. Accepts new-style fields plus legacy aliases
   * (`system_prompt`, `tags_json`, `tools_json`, `memory_tags`, `lite_enabled`, `created_at`).
   * Writes the domain first, then re-projects `<slug>/SKILL.md`.
   */
  async save(skill: any) {
    try {
      if (!skill || typeof skill !== 'object' || Array.isArray(skill)) throw remoteError('skillStore/invalid-argument', 'skill must be an object')
      const table = await this.table()
      const rawId = typeof skill.id === 'string' && skill.id.trim() !== '' ? skill.id.trim() : null
      const existingKey = rawId === null ? null : this.findKey(table, rawId)
      const existing = existingKey === null ? undefined : (table.get(existingKey) as SkillRecord | undefined)
      const taken = new Set<string>()
      for (const [key, value] of table.entries()) {
        if (key !== existingKey && value && typeof (value as SkillRecord).slug === 'string') taken.add((value as SkillRecord).slug)
      }
      let record: SkillRecord
      try {
        record = normalizeSkillInput(skill, existing ?? null, { now: this.now(), takenSlugs: taken })
      } catch (error) {
        throw remoteError('skillStore/invalid-argument', errorMessage(error))
      }
      // An existing record whose slug collides with another record (corrupt data) gets a fresh slug.
      if (existing && taken.has(record.slug)) {
        record.slug = assignSlug(record.name, record.id, taken)
        record.dshSkillFile = dshSkillFileFor(record.slug)
      }
      const key = recordKey(record.id)
      await table.put(key, record)
      if (existingKey !== null && existingKey !== key) await table.delete(existingKey)
      let projection: { ok: boolean; written?: boolean; removedPrevious?: boolean; error?: string }
      try {
        const projected = this.requireProjector().projectOne(record, existing?.slug ?? null)
        projection = { ok: true, ...projected }
        this.lastProjectionError = null
      } catch (error) {
        projection = { ok: false, error: errorMessage(error) }
        this.lastProjectionError = projection.error
      }
      return { skill: toView(record, true), created: existing === undefined, projection }
    } catch (error) {
      throw wrapFailure('skillStore/save-failed', error)
    }
  }

  async delete(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('skillStore/invalid-argument', 'id must be a non-empty string')
    try {
      const table = await this.table()
      const key = this.findKey(table, id)
      if (key === null) return { deleted: false, projectionRemoved: false }
      const record = table.get(key) as SkillRecord | undefined
      const removed = await table.delete(key)
      let projectionRemoved = false
      if (record && this.projector) {
        try {
          projectionRemoved = this.projector.removeOne(record.slug)
        } catch (error) {
          this.lastProjectionError = errorMessage(error)
        }
      }
      return { deleted: removed !== false, projectionRemoved }
    } catch (error) {
      throw wrapFailure('skillStore/delete-failed', error)
    }
  }

  /** Regenerate the whole SKILL.md projection from the domain (boot does this automatically). */
  async regenerate() {
    try {
      const result = await this.regenerateFromDomain()
      this.lastProjectionError = null
      return { written: result.written, unchanged: result.unchanged, removed: result.removed, total: result.total }
    } catch (error) {
      this.lastProjectionError = errorMessage(error)
      throw wrapFailure('skillStore/regenerate-failed', error)
    }
  }

  /** Legacy `tools_json` → DSH tool allowlist for one skill (00-FREEZE R24 `mcp__<server>__<tool>`). */
  async toolAllowlist(id: string) {
    if (typeof id !== 'string' || id.trim() === '') throw remoteError('skillStore/invalid-argument', 'id must be a non-empty string')
    try {
      const table = await this.table()
      const key = this.findKey(table, id)
      const record = key === null ? undefined : (table.get(key) as SkillRecord | undefined)
      if (!record) throw remoteError('skillStore/not-found', `skill ${JSON.stringify(id)} was not found`, { id })
      const adapted = legacyToolAllowlist(record.tools)
      return { skillId: record.id, tools: record.tools, allow: adapted.allow, mapped: adapted.mapped, unmapped: adapted.unmapped }
    } catch (error) {
      throw wrapFailure('skillStore/tool-allowlist-failed', error)
    }
  }

  /** Read-only view of the projection: where it lives and whether each skill file exists. */
  async projectionStatus() {
    try {
      const table = await this.table()
      const records = sortForList(this.records(table))
      const projector = this.projector
      const manifest = projector ? projector.readManifest() : []
      const entries = projector ? projector.status(records) : []
      return {
        skillsRoot: this.skillsRoot ?? '',
        available: projector !== null,
        manifest,
        entries,
        lastError: this.lastProjectionError,
      }
    } catch (error) {
      throw wrapFailure('skillStore/projection-status-failed', error)
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'save', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
      { method: 'regenerate', invocation: { kind: 'direct' } },
      { method: 'toolAllowlist', invocation: { kind: 'direct' } },
      { method: 'projectionStatus', invocation: { kind: 'direct' } },
    ])
  }
}

export default SkillsKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'
