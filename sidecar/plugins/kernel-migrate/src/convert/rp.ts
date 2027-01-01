/** Converters: tavern (tavern/*.json + personas + lorebooks) and simulation (simulation/*.json + LS sim_defaults); old-root files are read-only (raw text archived by the raw pass). */
import path from 'node:path'
import type { MigrateEnv } from './env'
import { clone, parseJsonSafe, putTyped, setGlobalIdempotent } from './env'
import { classifyPath, effectiveManifest } from './manifest'
import { normalizeTavernConversation, normalizeTavernMessageForCompare, prepareMessages, sessionIdFor } from '../session/model'
import { legacyPersonaFromRecord } from '../inverse/domains'
import { filesDestMap, projectAvatarPath } from './files'
import { buildSessionEvents } from '../session/build'
import { asString, canonicalEqual, canonicalJson, isPlainObject, k, sha256Hex } from '../util'

function stemOf(rel: string): string {
  return path.posix.basename(rel).replace(/\.json$/i, '')
}

function readOldText(env: MigrateEnv, rel: string): string | null {
  try {
    const abs = path.resolve(env.paths.oldRoot, rel)
    const check = path.relative(env.paths.oldRoot, abs)
    if (check.startsWith('..') || path.isAbsolute(check)) return null
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return nodeReadFile(abs)
  } catch {
    return null
  }
}

import { readFileSync } from 'node:fs'
function nodeReadFile(abs: string): string {
  return readFileSync(abs, 'utf8')
}

export async function convertTavern(env: MigrateEnv): Promise<void> {
  const statConv = env.report.stat('tavern', 'files:tavern/*.json')
  const statMsgs = env.report.stat('tavern_messages', 'files:tavern/*.json#messages')
  const statPersona = env.report.stat('personas', 'settings:personas')
  const statLore = env.report.stat('lorebooks', 'files:lorebooks/*.json+lorebook.json')
  const entries = effectiveManifest(env).entries
  const domain = await env.store.openDomain('mychat_tavern')
  try {
    // ── conversations (tavern/*.json) ─────────────────────────────────────
    const tavernEntries = entries.filter(e => classifyPath(e.path) === 'tavern' && /\.json$/i.test(e.path))
    let done = 0
    for (const entry of tavernEntries) {
      statConv.srcCount += 1
      const text = readOldText(env, entry.path)
      const parsed = text === null ? { ok: false as const } : parseJsonSafe(text)
      if (text === null || !parsed.ok || !isPlainObject(parsed.value)) {
        statConv.rawArchived += 1
        env.report.warn('corrupt-json', entry.path)
        done += 1
        env.progress.tick('tavern', done, tavernEntries.length, entry.path)
        continue
      }
      const raw = parsed.value
      const fallbackId = stemOf(entry.path)
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : fallbackId
      const sessionId = sessionIdFor('tavern', id)
      let rawMessages: any[] = []
      if (Array.isArray(raw.messages)) rawMessages = raw.messages
      else if (raw.messages !== undefined) env.report.warn('tavern-messages-not-array', entry.path)
      const prepared = prepareMessages('tavern', rawMessages, sessionId)
      statMsgs.srcCount += rawMessages.length
      statMsgs.rawArchived += prepared.invalid.length
      const normalized = normalizeTavernConversation(raw, fallbackId)
      const record = clone(normalized)
      const key = k(sessionId)
      try {
        const result = await putTyped(env, domain, 'mychat_tavern', 'conversations', key, record)
        statConv.dstCount += 1
        void result
        const built = buildSessionEvents({
          kind: 'tavern',
          legacyId: id,
          sessionId,
          cwd: env.paths.workspaceRoot,
          conversation: raw,
          messages: prepared.messages,
          resolveRoute: name => env.state.modelRoutes.get(name) ?? null,
          nowMs: env.nowMs,
        })
        const sourceMessages = prepared.messages.map(m => normalizeTavernMessageForCompare(m))
        env.state.sessionJobs.push({
          kind: 'tavern',
          legacyId: id,
          sessionId,
          header: built.header,
          events: built.events,
          convRecord: record,
          bookmarks: new Set<string>(),
          sourceMessages,
          sourceConversation: normalized,
          srcSha256: sha256Hex(canonicalJson({ conversation: normalized, messages: sourceMessages })),
          entities: { conv: 'tavern', msg: 'tavern_messages' },
        })
      } catch (error) {
        env.report.fail('tavern', entry.path, 'write-failed', String((error as Error)?.message ?? error))
        env.report.fail('tavern_messages', entry.path, 'conversation-write-failed', 'conversation record was not written', prepared.messages.length)
      }
      done += 1
      env.progress.tick('tavern', done, tavernEntries.length, id)
    }
    env.progress.tick('tavern', done, tavernEntries.length, undefined, true)

    // ── personas (from settings key `personas`, parsed by the settings pass) ──
    const seenPersona = new Set<string>()
    const personaDestMap = filesDestMap(env)
    for (const persona of env.state.personas) {
      if (seenPersona.has(persona.id)) continue
      seenPersona.add(persona.id)
      statPersona.srcCount += 1
      const key = k(persona.id)
      try {
        // Project the persona avatar into the migrated file library; the raw original stays in legacyAvatarPath.
        const rec = clone(persona)
        if (typeof persona.avatarPath === 'string' && persona.avatarPath !== '') {
          const mapped = projectAvatarPath(env, persona.avatarPath, personaDestMap)
          if (mapped !== null && mapped !== persona.avatarPath) {
            rec.avatarPath = mapped
            rec.legacyAvatarPath = persona.avatarPath
          }
        }
        const result = await putTyped(env, domain, 'mychat_tavern', 'personas', key, rec)
        statPersona.dstCount += 1
        if (result === 'skipped') statPersona.skipped += 1
        const stored = domain.table('personas').get(key)
        if (canonicalEqual(legacyPersonaFromRecord(stored), persona) && canonicalEqual(stored, rec)) statPersona.roundtripOk += 1
        else {
          statPersona.roundtripFail += 1
          env.report.fail('personas', persona.id, 'd2-roundtrip', 'reconstructed persona differs from source')
        }
      } catch (error) {
        env.report.fail('personas', persona.id, 'write-failed', String((error as Error)?.message ?? error))
      }
    }
    env.progress.tick('personas', statPersona.srcCount, statPersona.srcCount, undefined, true)

    // ── lorebooks (lorebooks/<id>.json + root lorebook.json) ───────────────
    let globalLorebook: Record<string, any> | null = null
    const loreEntries = entries.filter(e => classifyPath(e.path) === 'lorebook' && /\.json$/i.test(e.path))
    for (const entry of loreEntries) {
      statLore.srcCount += 1
      const text = readOldText(env, entry.path)
      const parsed = text === null ? { ok: false as const } : parseJsonSafe(text)
      if (text === null || !parsed.ok || !isPlainObject(parsed.value)) {
        statLore.rawArchived += 1
        env.report.warn('corrupt-json', entry.path)
        continue
      }
      const raw = parsed.value
      if (entry.path === 'lorebook.json') {
        globalLorebook = clone(raw)
        statLore.dstCount += 1
        statLore.roundtripOk += 1
        continue
      }
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : stemOf(entry.path)
      const record = { id, ...clone(raw) }
      if (record.id !== id) record.id = id
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_tavern', 'lorebooks', key, record)
        statLore.dstCount += 1
        if (result === 'skipped') statLore.skipped += 1
        const stored = domain.table('lorebooks').get(key)
        // Compare against the old shape: the record minus the synthetic `id` (when the source had none).
        const expected = typeof raw.id === 'string' && raw.id !== '' ? raw : { ...clone(raw), id }
        if (canonicalEqual(stored, expected)) statLore.roundtripOk += 1
        else {
          statLore.roundtripFail += 1
          env.report.fail('lorebooks', id, 'd2-roundtrip', 'reconstructed lorebook differs from source')
        }
      } catch (error) {
        env.report.fail('lorebooks', id, 'write-failed', String((error as Error)?.message ?? error))
      }
    }
    env.progress.tick('lorebooks', statLore.srcCount, statLore.srcCount, undefined, true)

    // ── global ─────────────────────────────────────────────────────────────
    const global = {
      schemaVersion: 1 as const,
      activePersonaId: env.state.activePersonaId,
      enabledLorebookIds: env.state.enabledLorebookIds,
      globalLorebook,
    }
    const globalSkipped = canonicalEqual(domain.global.get(), global)
    await setGlobalIdempotent(env, domain, 'mychat_tavern', global)
    if (globalSkipped && globalLorebook !== null) statLore.skipped += 1
  } finally {
    await env.store.closeDomain(domain)
  }
}

export async function convertSim(env: MigrateEnv): Promise<void> {
  const statConv = env.report.stat('simulation', 'files:simulation/*.json')
  const statMsgs = env.report.stat('sim_messages', 'files:simulation/*.json#messages')
  const entries = effectiveManifest(env).entries
  const domain = await env.store.openDomain('mychat_sim')
  try {
    const simEntries = entries.filter(e => classifyPath(e.path) === 'simulation' && /\.json$/i.test(e.path))
    let done = 0
    for (const entry of simEntries) {
      statConv.srcCount += 1
      const text = readOldText(env, entry.path)
      const parsed = text === null ? { ok: false as const } : parseJsonSafe(text)
      if (text === null || !parsed.ok || !isPlainObject(parsed.value)) {
        statConv.rawArchived += 1
        env.report.warn('corrupt-json', entry.path)
        done += 1
        env.progress.tick('simulation', done, simEntries.length, entry.path)
        continue
      }
      const raw = parsed.value
      const fallbackId = stemOf(entry.path)
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : fallbackId
      const sessionId = sessionIdFor('sim', id)
      let rawMessages: any[] = []
      if (Array.isArray(raw.messages)) rawMessages = raw.messages
      else if (raw.messages !== undefined) env.report.warn('simulation-messages-not-array', entry.path)
      const prepared = prepareMessages('sim', rawMessages, sessionId)
      statMsgs.srcCount += rawMessages.length
      statMsgs.rawArchived += prepared.invalid.length
      const normalized = normalizeTavernConversation(raw, fallbackId)
      const record = clone(normalized)
      const key = k(sessionId)
      try {
        const result = await putTyped(env, domain, 'mychat_sim', 'conversations', key, record)
        statConv.dstCount += 1
        void result
        const built = buildSessionEvents({
          kind: 'sim',
          legacyId: id,
          sessionId,
          cwd: env.paths.workspaceRoot,
          conversation: raw,
          messages: prepared.messages,
          resolveRoute: name => env.state.modelRoutes.get(name) ?? null,
          nowMs: env.nowMs,
        })
        const sourceMessages = prepared.messages.map(m => normalizeTavernMessageForCompare(m))
        env.state.sessionJobs.push({
          kind: 'sim',
          legacyId: id,
          sessionId,
          header: built.header,
          events: built.events,
          convRecord: record,
          bookmarks: new Set<string>(),
          sourceMessages,
          sourceConversation: normalized,
          srcSha256: sha256Hex(canonicalJson({ conversation: normalized, messages: sourceMessages })),
          entities: { conv: 'simulation', msg: 'sim_messages' },
        })
      } catch (error) {
        env.report.fail('simulation', entry.path, 'write-failed', String((error as Error)?.message ?? error))
        env.report.fail('sim_messages', entry.path, 'conversation-write-failed', 'conversation record was not written', prepared.messages.length)
      }
      done += 1
      env.progress.tick('simulation', done, simEntries.length, id)
    }
    env.progress.tick('simulation', done, simEntries.length, undefined, true)

    // sim_defaults (localStorage) → global.defaults
    let defaults: Record<string, any> | null = null
    const rawDefaults = env.staging.lsMap.get('sim_defaults')
    if (rawDefaults !== undefined) {
      const parsed = parseJsonSafe(rawDefaults)
      if (parsed.ok && isPlainObject(parsed.value)) {
        defaults = clone(parsed.value)
        env.state.lsOutcome.set('sim_defaults', true)
      } else {
        env.state.lsOutcome.set('sim_defaults', false)
        env.report.warn('sim-defaults-bad-json', 'sim_defaults')
      }
    }
    await setGlobalIdempotent(env, domain, 'mychat_sim', { schemaVersion: 1, defaults })
  } finally {
    await env.store.closeDomain(domain)
  }
  void asString
}
